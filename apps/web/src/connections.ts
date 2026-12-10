import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ConnectStart, ConnectionCell, ConnectionRow, ConnectionsView, Provider } from "@workbench/contracts";
import type { Api } from "./api.ts";

// 0.6.2 D: the person's tools as 설정 › 연결, the key button, the first-run question and the sign-in card show them.
// ONE copy of the gateway's view for the window (ConnectionsProvider in App): read when something opens it, and fetched
// again plainly when the gateway says it changed (`connections.changed`) — a plain fetch never makes the gateway read.

export const STATE_WORD: Record<ConnectionCell["state"], string> = {
  connected: "연결됨", needsAuth: "로그인 필요", failed: "연결 실패", off: "꺼짐", checking: "확인 중", supplied: "전달함", unknown: "확인 못 함",
};
export const STATE_TONE: Record<ConnectionCell["state"], "" | "ok" | "warn"> = {
  connected: "ok", needsAuth: "warn", failed: "warn", off: "", checking: "", supplied: "", unknown: "",
};
export const ENGINE_NAME: Record<Provider, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
export const ENGINES: Provider[] = ["claude", "codex", "gemini"];

/** A cell that needs the person: switched on, and its engine says sign in or failed. */
export type Attention = { row: ConnectionRow; provider: Provider; cell: ConnectionCell };
export function attentionOf(view: ConnectionsView | null): Attention[] {
  if (!view) return [];
  const out: Attention[] = [];
  for (const row of view.rows) for (const provider of ENGINES) {
    const cell = row[provider];
    if (cell?.on && (cell.state === "needsAuth" || cell.state === "failed")) out.push({ row, provider, cell });
  }
  return out;
}

/** One line for the key button's popup: how many of the person's connections are on, and whether they are well. */
export function summaryLine(view: ConnectionsView | null): string {
  if (!view) return "연결을 확인하는 중입니다.";
  const on = view.rows.filter((row) => ENGINES.some((provider) => row[provider]?.on));
  if (!view.rows.length) return "아직 연결한 도구가 없습니다. 새로 연결에서 시작하세요.";
  if (!on.length) return view.choice.answer === null ? `찾은 도구 ${view.rows.length}개를 아직 쓰지 않습니다.` : `찾은 도구 ${view.rows.length}개를 모두 꺼 두었습니다.`;
  const problems = attentionOf(view).length;
  if (problems) return `켜 둔 도구 ${on.length}개 가운데 ${problems}곳이 손볼 것이 있습니다.`;
  if (on.some((row) => ENGINES.some((provider) => row[provider]?.on && row[provider]?.state === "checking"))) return `켜 둔 도구 ${on.length}개를 확인하는 중입니다.`;
  return `켜 둔 도구 ${on.length}개, 손볼 것 없습니다.`;
}

/** What the window does with a connect key's answer: open the address (on this click), or show the terminal tab. */
export type ConnectHandler = (start: ConnectStart) => void;

export type ConnectionsApi = {
  view: ConnectionsView | null;
  error: string;
  /** The page, the popup or the question opened: fetch, and let the gateway read state if it is stale. */
  opened(): void;
  /** 다시 확인 (the gateway keeps to once a minute). */
  check(): Promise<void>;
  /** Replace the view with an answer the gateway gave (a switch, an answer). */
  set(view: ConnectionsView): void;
  /** A connect key: sign in or open the way (the address opens on this click; a terminal tab shows). */
  connect(provider: Provider, name: string): Promise<ConnectStart>;
  api: Api;
  onStart: ConnectHandler;
};

export const ConnectionsContext = createContext<ConnectionsApi | null>(null);
export const useConnectionsContext = () => useContext(ConnectionsContext);

/**
 * The window's one copy. `version`: the state's `connections.changed` counter with the engines' install and sign-in
 * state (an engine found or signed in a moment after the window opened changes what the view can say).
 */
export function useConnections(api: Api | null, version: number | string, onStart: ConnectHandler): ConnectionsApi | null {
  const [view, setView] = useState<ConnectionsView | null>(null);
  const [error, setError] = useState("");
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const fetchView = useCallback(async (opened: boolean) => {
    if (!api || api.isRemote) return;
    try { const next = await api.connections(opened); if (live.current) { setView(next); setError(""); } }
    catch (reason) { if (live.current) setError(reason instanceof Error ? reason.message : String(reason)); }
  }, [api]);
  // Once when the window starts (the gateway reads lazily, at most once a minute), then plainly on each change.
  const started = useRef(false);
  useEffect(() => { void fetchView(!started.current); started.current = true; }, [fetchView, version]);
  const startRef = useRef(onStart); startRef.current = onStart;
  if (!api || api.isRemote) return null;
  return {
    view, error, api,
    opened: () => void fetchView(true),
    check: async () => { try { const next = await api.checkConnections(); if (live.current) setView(next); } catch (reason) { if (live.current) setError(reason instanceof Error ? reason.message : String(reason)); } },
    set: (next) => setView(next),
    connect: async (provider, name) => { const start = await api.connect(provider, name); startRef.current(start); return start; },
    onStart: (start) => startRef.current(start),
  };
}
