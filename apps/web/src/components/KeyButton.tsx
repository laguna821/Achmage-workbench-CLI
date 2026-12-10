import { useEffect, useState } from "react";
import type { CredentialsState } from "@workbench/contracts";
import { attentionOf, ENGINE_NAME, STATE_WORD, summaryLine, type ConnectionsApi } from "../connections.ts";
import { Icon } from "./Icon.tsx";
import { Popover } from "./Popover.tsx";
import "../styles/connections.css";

// The key button (0.6.2 D, after Aside's): a small popup — what needs the person first (로그인 필요, 연결 실패, each
// with its one key), one line about the rest, 새로 연결, the secret vault, and 전체 보기 (설정 › 연결).

export function KeyButton({ connections, onAll, onNew, onVault }: {
  connections: ConnectionsApi;
  /** 전체 보기: 설정 › 연결. */
  onAll(): void;
  /** 새로 연결: 설정 › 연결 with the catalog open. */
  onNew(): void;
  /** 비밀 보관함: 설정 › 비밀 보관함. */
  onVault(): void;
}) {
  const [open, setOpen] = useState(false);
  const [vault, setVault] = useState<CredentialsState | null>(null);
  const [said, setSaid] = useState(""), [problem, setProblem] = useState("");
  const needs = attentionOf(connections.view);
  useEffect(() => {
    if (!open) return;
    setSaid(""); setProblem("");
    connections.opened();
    let live = true;
    void connections.api.request<CredentialsState>("GET", "/api/channels/credentials").then((next) => { if (live) setVault(next); }, () => undefined);
    return () => { live = false; };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => setOpen(false);
  const label = needs.length ? `연결, 손볼 것 ${needs.length}개` : "연결과 비밀 보관함";
  return <div className="anchor key-anchor">
    <button type="button" className={`icon-button shell-keys${open ? " pressed" : ""}`} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>
      <Icon name="key" size={18} />
      {needs.length ? <span className="shell-attention-count key-count">{needs.length}</span> : null}
    </button>
    <Popover open={open} onClose={close} align="right" role="dialog" label="연결" className="key-popup">
      <div className="key-popup-body">
        <p className="key-popup-title">연결</p>
        {needs.length ? <ul className="key-needs" aria-label="손볼 연결">
          {needs.map(({ row, provider, cell }) => <li key={`${row.name}:${provider}`} data-state={cell.state}>
            <span className="key-need-text"><strong>{row.kind === "connector" ? row.name.replace(/^claude\.ai /, "") : row.name}</strong><span>{ENGINE_NAME[provider]}, {STATE_WORD[cell.state]}{cell.reason ? `: ${cell.reason}` : ""}</span></span>
            <button type="button" className="button small" onClick={() => {
              setProblem("");
              if (cell.state === "needsAuth") void connections.connect(provider, row.name).then((start) => setSaid(start.message), (reason) => setProblem(reason instanceof Error ? reason.message : String(reason)));
              else void connections.check().then(() => setSaid("다시 확인합니다."));
            }}>{cell.state === "needsAuth" ? "연결" : "다시 연결"}</button>
          </li>)}
        </ul> : <p className="key-calm">손볼 연결이 없습니다.</p>}
        <p className="key-summary">{summaryLine(connections.view)}</p>
        {said ? <p className="conn-said" role="status">{said}</p> : null}
        {problem ? <p className="notice notice-error compact" role="alert">{problem}</p> : null}
        <button type="button" className="button small key-new" onClick={() => { close(); onNew(); }}><Icon name="plus" size={14} /> 새로 연결</button>
        <div className="key-vault">
          <span><Icon name="shield" size={14} /> 비밀 보관함</span>
          <span className="key-vault-count">{!vault ? "" : vault.locked ? "잠김" : `항목 ${vault.entries.length}개${vault.waiting.length ? `, 기다리는 요청 ${vault.waiting.length}개` : ""}`}</span>
          <button type="button" className="text-button" onClick={() => { close(); onVault(); }}>{vault?.waiting.length ? "넣기" : "열기"}</button>
        </div>
        <button type="button" className="text-button key-all" onClick={() => { close(); onAll(); }}>전체 보기</button>
      </div>
    </Popover>
  </div>;
}
