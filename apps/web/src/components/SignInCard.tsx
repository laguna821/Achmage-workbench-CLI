import { useEffect, useRef, useState } from "react";
import type { TranscriptItem } from "@workbench/contracts";
import { ENGINE_NAME, useConnectionsContext } from "../connections.ts";
import { Icon } from "./Icon.tsx";
import "../styles/connections.css";

// 0.6.2 E1: a tool call failed because its MCP server needs a sign-in. The card offers 다시 로그인 — the same connect
// key as 설정 › 연결 (the engine's own sign-in, on this click; never a browser opened by itself).
// 0.6.4 P4: once the server reads 연결됨 the work goes on by itself — the person no longer has to come back and type
// "계속". A card whose sign-in happened elsewhere (or before this window opened) offers one button, 이어서 진행.

type Notice = Extract<TranscriptItem, { kind: "notice" }>;

/** What the conversation is sent when its sign-in is done (the engine picks up what it was doing). */
export const SIGN_IN_CONTINUE = "로그인되었습니다. 하던 일을 이어서 진행해 주세요.";
/** How often, and for how long, the state is looked at again after 다시 로그인 was pressed. */
const CHECK_EVERY_MS = 15_000, CHECK_FOR_MS = 10 * 60_000;

export function SignInCard({ item, sessionId }: { item: Notice & { signIn: NonNullable<Notice["signIn"]> }; sessionId?: string }) {
  const connections = useConnectionsContext();
  const { provider, server, connector } = item.signIn;
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(""), [problem, setProblem] = useState("");
  const [pressed, setPressed] = useState(false), [continued, setContinued] = useState(false);
  const sent = useRef(false);
  const row = connections?.view?.rows.find((entry) => entry.name === server);
  const done = row?.[provider]?.state === "connected";
  const shown = connector ? server.replace(/^claude\.ai /, "") : server;
  const press = async () => {
    if (!connections) return;
    setBusy(true); setProblem(""); setSaid("");
    try { setSaid((await connections.connect(provider, server)).message); setPressed(true); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  // The same request id for one card: a second send (another window, a reload) is the gateway's duplicate, not a second request.
  const goOn = () => {
    if (!connections || !sessionId || sent.current) return;
    sent.current = true;
    setContinued(true);
    void connections.api.send(sessionId, `signin-continue:${item.id}`, SIGN_IN_CONTINUE).catch((reason: unknown) => {
      sent.current = false; setContinued(false);
      setProblem(reason instanceof Error ? reason.message : String(reason));
    });
  };
  // After 다시 로그인: the state is read again every so often until it is 연결됨 (the sign-in happens in the engine's own window).
  useEffect(() => {
    if (!connections || !pressed || done) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > CHECK_FOR_MS) { window.clearInterval(timer); return; }
      void connections.check().catch(() => undefined);
    }, CHECK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [connections, pressed, done]);
  // Signed in after the person pressed the key here: the work goes on without another word.
  useEffect(() => { if (done && pressed) goOn(); });
  const canGoOn = Boolean(connections && sessionId);
  return <div className="signin-card" role="status" data-state={done ? "done" : "needed"} data-provider={provider}>
    <span className="signin-card-mark" aria-hidden><Icon name={done ? "check" : "key"} size={18} /></span>
    <div className="signin-card-text">
      <p className="signin-card-title">{done ? `${shown}에 로그인했습니다` : item.text}</p>
      <p className="signin-card-hint">{done ? (continued ? "하던 일을 이어 갑니다." : canGoOn ? "로그인되어 있습니다." : "‘계속’이라고 보내면 이어 갑니다.")
        : connections ? `${ENGINE_NAME[provider]}가 이 ${connector ? "커넥터" : "서버"}를 쓰려면 로그인해야 합니다. 로그인하면 하던 일을 스스로 이어 갑니다.`
        : "이 PC의 앱에서 설정 › 연결을 열어 로그인하세요."}</p>
      {said ? <p className="signin-card-hint">{said}</p> : null}
      {problem ? <p className="signin-card-hint" role="alert">{problem}</p> : null}
    </div>
    {connections && !done ? <button type="button" className="button small" disabled={busy} aria-busy={busy || undefined} onClick={() => void press()}>다시 로그인</button> : null}
    {done && canGoOn && !continued ? <button type="button" className="button small" onClick={goOn}>이어서 진행</button> : null}
  </div>;
}
