import { useEffect, useRef, useState } from "react";
import type { ToolsSheet as Sheet } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine } from "../team/team-api.ts";
import { amendApi } from "./amend-api.ts";
import "./amend.css";

// 0.5.8 unit 55a (Z6, HC-19): 도구가 바뀌면 다시 묻기 — the FIRST time a team's page is opened after a role's engine / model
// or the installed build changed since the plan's last approval, ONE sheet (a passage, not a stop): the steps, checks and
// limits with 「무엇을 막으려고 있는가」 and 「마지막으로 걸린 때」 (by rule from the journal). 그대로 둔다 / 다시 살핀다 (the
// chosen lines go to the creator). Nothing changes until an approved revision. The gateway remembers it was shown.

const KIND_WORD = { step: "단계", check: "확인", limit: "한도", recheck: "역할 노트" } as const;

export function ToolsSheetView({ sheet, onAnswer, onClose, busy, line }: { sheet: Sheet; onAnswer: (choice: "keep" | "recheck", lines: string[]) => void; onClose: () => void; busy: boolean; line: string | null }) {
  const [picked, setPicked] = useState<string[]>([]);
  const toggle = (text: string) => setPicked((now) => (now.includes(text) ? now.filter((entry) => entry !== text) : [...now, text]));
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog tools-sheet" role="dialog" aria-modal="true" aria-label="도구가 바뀌었습니다" data-tools-sheet={sheet.key}>
        <h2 className="nav-dialog-title">도구가 바뀌었습니다 — 아직 필요한가요?</h2>
        <ul className="tools-changes">{sheet.changes.map((change) => <li key={change.line}>{change.line}</li>)}</ul>
        <p className="tools-lead">「{sheet.title}」의 단계 · 확인 · 한도를 한 번 보여 드립니다. 고르기 전에는 아무것도 바뀌지 않습니다. 다시 살필 줄을 고르면 크리에이터가 새 판을 쓰고, 그 판을 승인해야 바뀝니다.</p>
        <div className="tools-scroll">
          <table className="tools-table">
            <thead><tr><th scope="col" aria-label="고르기" /><th scope="col">무엇</th><th scope="col">무엇을 막으려고 있는가</th><th scope="col">마지막으로 걸린 때</th></tr></thead>
            <tbody>
              {sheet.items.map((item) => (
                <tr key={item.key} data-tools-item={item.kind}>
                  <td><input type="checkbox" aria-label={`다시 살피기: ${item.text}`} checked={picked.includes(item.text)} onChange={() => toggle(item.text)} /></td>
                  <td><span className="team-badge">{KIND_WORD[item.kind]}</span> {item.seq ? `${item.seq}단계 ` : ""}{item.role ? `「${item.role}」 ` : ""}{item.text}</td>
                  <td>{item.why}</td>
                  <td className="tools-caught">{item.lastCaught}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {line ? <p className="team-line" role="status">{line}</p> : null}
        <div className="nav-dialog-foot">
          <button type="button" className="button" disabled={busy} onClick={() => onAnswer("keep", [])} autoFocus>그대로 둔다</button>
          <button type="button" className="button primary" disabled={busy || !picked.length} onClick={() => onAnswer("recheck", picked)}>{picked.length ? `다시 살핀다(${picked.length}줄)` : "다시 살핀다"}</button>
        </div>
      </div>
    </div>
  );
}

/** Opens the sheet once when the team's page opens (the gateway shows it only the first time after a change). */
export function ToolsSheetOnOpen({ api, workId, enabled = true }: { api: Api; workId: string; enabled?: boolean }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || asked.current === workId) return;
    asked.current = workId;
    let live = true;
    void amendApi(api).toolsOpen(workId).then((answer) => { if (live && answer?.sheet) setSheet(answer.sheet); }, () => undefined);
    return () => { live = false; };
  }, [api, workId, enabled]);
  if (!sheet) return null;
  const answer = (choice: "keep" | "recheck", lines: string[]) => {
    setBusy(true); setLine(null);
    void amendApi(api).toolsAnswer(workId, { key: sheet.key, choice, lines }).then(
      (done) => { if (choice === "keep") setSheet(null); else setLine(done.line); },
      (reason) => setLine(errorLine(reason)),
    ).finally(() => setBusy(false));
  };
  return <ToolsSheetView sheet={sheet} busy={busy} line={line} onAnswer={answer} onClose={() => setSheet(null)} />;
}
