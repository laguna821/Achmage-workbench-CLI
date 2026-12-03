import { useEffect, useState } from "react";
import type { SaidFirstToday } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { talkApi, messageOf } from "./talk-api.ts";
import { SAID_FIRST_MAX, SAID_FIRST_OVER } from "./talk-words.ts";
import { useTalkRead } from "./use-talk.ts";
import "./talk.css";

// Rule 14 on screen: ONE daily number for everything the system says first on a messenger (case notices, proposals,
// 이야깃거리, suggestions, the weekly page), with today's count and what happens over it. Settings › 메신저 (full) and the
// expert's page (small, read only — the number is changed in one place).

export function SaidFirstSetting({ api, version = "0" }: { api: Api; version?: string }) {
  const { data, status, reload } = useTalkRead(api, api.isRemote ? null : "talk:attention", version, (client) => talkApi(client).attention());
  const [shown, setShown] = useState<SaidFirstToday | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  // The answer of a save shows at once; the next read (this one's reload, or an event) replaces it.
  useEffect(() => { setShown(null); }, [data]);
  if (status === "off" || api.isRemote) return null;
  const today = shown ?? data;
  const save = (daily: number) => {
    setBusy(true); setLine(null);
    void talkApi(api).setAttention(daily).then((answer) => { setShown(answer); setLine("저장했습니다."); reload(); }, (reason) => setLine(messageOf(reason, "저장하지 못했습니다."))).finally(() => setBusy(false));
  };
  return (
    <section className="said-first" aria-label="하루에 먼저 꺼내는 말" data-said-first="">
      <p className="said-first-head">먼저 꺼내는 말</p>
      {today ? (
        <>
          <label className="said-first-row">
            <span>하루에 먼저 꺼내는 말</span>
            <select className="pn-input said-first-number" aria-label="하루에 먼저 꺼내는 말의 수" value={today.daily} disabled={busy} onChange={(event) => save(Number(event.target.value))}>
              {Array.from({ length: SAID_FIRST_MAX + 1 }, (_, value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <span>개</span>
          </label>
          <p className="said-first-today" data-said-first-today="">{today.line}</p>
          <p className="said-first-note">{SAID_FIRST_OVER}</p>
          <p className="said-first-note">전문가의 사안 알림, 제안, 이야깃거리, 주간 한 장이 여기에 듭니다. 0이면 메신저로 먼저 말을 꺼내지 않습니다.</p>
          {line ? <p className="said-first-said" role="status">{line}</p> : null}
        </>
      ) : <p className="said-first-note">{status === "error" ? "읽지 못했습니다." : "읽는 중입니다."}</p>}
    </section>
  );
}

/** The expert's page: today's count, small, and where the number is changed. */
export function SaidFirstSmall({ today }: { today: SaidFirstToday | null }) {
  if (!today) return null;
  return <p className="said-first-small" data-said-first-small="">{today.line} · 하루 {today.daily}개까지 메신저로 — 설정 › 메신저에서 바꿉니다</p>;
}
