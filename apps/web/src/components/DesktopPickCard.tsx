import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { DesktopState, DesktopWindow, TranscriptItem } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { ROW_STATES } from "../row-state.ts";
import { DesktopWindowFields } from "./DesktopTargetPicker.tsx";
import { featureError } from "./FeatureDialog.tsx";
import { Icon } from "./Icon.tsx";
import { StateWord } from "./StateMark.tsx";
import "../styles/desktop-pick.css";

type Notice = Extract<TranscriptItem, { kind: "notice" }>;

/**
 * The gateway the window-picker card asks (0.6.2 E2): this PC's own window only. A phone, another device or a view
 * without it shows the card's words and where to pick.
 */
export const DesktopPickContext = createContext<Api | null>(null);

const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * 0.6.2 E2: the engine asked for an app window (workbench-desktop) before one was chosen for this conversation. The card
 * asks the person here: the official tool's install when it is missing, the open windows, the keyboard·mouse choice.
 * Picking connects the window and the conversation goes on (the gateway sends the request); nothing is picked for them.
 */
export function DesktopPickCard({ item, sessionId }: { item: Notice; sessionId: string }) {
  if (item.desktopPick === "picked") return <div className="notice notice-info desktop-pick-done" role="status"><Icon name="check" size={14} /> {item.text}</div>;
  if (item.desktopPick !== "open") return <div className="notice notice-info desktop-pick-done" role="status">앱 창은 아래 새 카드에서 다시 고릅니다.</div>;
  return <OpenCard item={item} sessionId={sessionId} />;
}

function OpenCard({ item, sessionId }: { item: Notice; sessionId: string }) {
  const api = useContext(DesktopPickContext);
  const [state, setState] = useState<DesktopState | null>(null);
  const [windows, setWindows] = useState<DesktopWindow[] | null>(null);
  const [windowId, setWindowId] = useState("");
  const [headed, setHeaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const loadWindows = async () => {
    if (!api) return;
    const list = await api.request<DesktopWindow[]>("GET", "/api/desktop/windows");
    if (live.current) setWindows(list);
  };
  const perform = async (run: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await run(); } catch (reason) { if (live.current) setError(featureError(reason)); } finally { if (live.current) setBusy(false); }
  };
  useEffect(() => {
    live.current = true;
    if (api) void perform(async () => {
      const next = await api.request<DesktopState>("GET", "/api/desktop");
      if (!live.current) return;
      setState(next);
      if (next.installed) await loadWindows();
    });
    return () => { live.current = false; };
  }, [api]);
  const head = (
    <div className="entry-head">
      <Icon name="grid" size={15} />
      <span className="entry-who">외부 앱</span>
      <StateWord state={ROW_STATES.attention} className="entry-state" />
      <time className="entry-when" dateTime={new Date(item.at).toISOString()}>{clock(item.at)}</time>
    </div>
  );
  const hint = <p className="entry-body">AI가 외부 앱을 다루려면 이 대화에 쓸 앱 창이 필요합니다. 창을 고르면 AI가 이어서 진행합니다.</p>;
  if (!api) {
    return <div className="approval-card entry desktop-pick" data-kind="desktop-pick" data-state="waiting" role="note">
      {head}<p className="entry-question approval-title">{item.text}</p>{hint}
      <p className="entry-body">PC의 Workbench 창에서 이 카드로 고를 수 있습니다.</p>
    </div>;
  }
  const installed = Boolean(state?.installed);
  return <form className="approval-card entry desktop-pick" data-kind="desktop-pick" data-state="waiting" aria-label={item.text}
    onSubmit={event => { event.preventDefault(); if (windowId) void perform(() => api.request("PUT", `/api/desktop/sessions/${encodeURIComponent(sessionId)}`, { windowId, headed, cardId: item.id })); }}>
    {head}
    <p className="entry-question approval-title">{item.text}</p>
    {hint}
    <div className="entry-body desktop-pick-fields">
      {!state ? <p role="status">외부 앱 도구 확인 중…</p>
        : !state.supported ? <p>이 운영체제·CPU용 공식 실행 파일이 아직 없습니다.</p>
        : !installed ? <p>{state.installing ? "공식 도구(agent-desktop)를 설치하는 중입니다." : "앱 창을 다루는 공식 도구(agent-desktop)가 아직 없습니다. 설치하면 열린 앱 창을 고를 수 있습니다."}</p>
        : <fieldset disabled={busy}><DesktopWindowFields windows={windows ?? []} windowId={windowId} onWindow={setWindowId} headed={headed} onHeaded={setHeaded} /></fieldset>}
      {error ? <p role="alert" className="notice notice-error compact">{error}</p> : null}
    </div>
    <div className="entry-keys approval-actions">
      {state?.supported && !installed ? (
        <button type="button" className="button primary" disabled={busy || state.installing} onClick={() => void perform(async () => {
          await api.request("POST", "/api/desktop/install");
          const next = await api.request<DesktopState>("GET", "/api/desktop");
          if (live.current) setState(next);
          if (next.installed) await loadWindows();
        })}>공식 도구 설치하고 앱 목록 보기</button>
      ) : installed ? <>
        <button type="button" className="button" disabled={busy} onClick={() => void perform(loadWindows)}><Icon name="refresh" size={13} /> 열린 앱 창 새로고침</button>
        <button type="submit" className="button primary" disabled={busy || !windowId}>이 창 연결</button>
      </> : null}
    </div>
  </form>;
}
