import { useState } from "react";
import type { TranscriptItem } from "@workbench/contracts";
import { ENGINE_NAME, useConnectionsContext } from "../connections.ts";
import { Icon } from "./Icon.tsx";
import "../styles/connections.css";

// 0.6.2 E1: a tool call failed because its MCP server needs a sign-in. The card offers 다시 로그인 — the same connect
// key as 설정 › 연결 (the engine's own sign-in, on this click; never a browser opened by itself). Once the server reads
// 연결됨 the card says so; the person sends "계속" to go on (no resend of the last request is invented here).

type Notice = Extract<TranscriptItem, { kind: "notice" }>;

export function SignInCard({ item }: { item: Notice & { signIn: NonNullable<Notice["signIn"]> } }) {
  const connections = useConnectionsContext();
  const { provider, server, connector } = item.signIn;
  const [busy, setBusy] = useState(false), [said, setSaid] = useState(""), [problem, setProblem] = useState("");
  const row = connections?.view?.rows.find((entry) => entry.name === server);
  const done = row?.[provider]?.state === "connected";
  const shown = connector ? server.replace(/^claude\.ai /, "") : server;
  const press = async () => {
    if (!connections) return;
    setBusy(true); setProblem(""); setSaid("");
    try { setSaid((await connections.connect(provider, server)).message); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  return <div className="signin-card" role="status" data-state={done ? "done" : "needed"} data-provider={provider}>
    <span className="signin-card-mark" aria-hidden><Icon name={done ? "check" : "key"} size={18} /></span>
    <div className="signin-card-text">
      <p className="signin-card-title">{done ? `${shown}에 로그인했습니다` : item.text}</p>
      <p className="signin-card-hint">{done ? "‘계속’이라고 보내면 이어 갑니다."
        : connections ? `${ENGINE_NAME[provider]}가 이 ${connector ? "커넥터" : "서버"}를 쓰려면 로그인해야 합니다. 로그인을 마친 뒤 ‘계속’이라고 보내 주세요.`
        : "이 PC의 앱에서 설정 › 연결을 열어 로그인하세요."}</p>
      {said ? <p className="signin-card-hint">{said}</p> : null}
      {problem ? <p className="signin-card-hint" role="alert">{problem}</p> : null}
    </div>
    {connections && !done ? <button type="button" className="button small" disabled={busy} aria-busy={busy || undefined} onClick={() => void press()}>다시 로그인</button> : null}
  </div>;
}
