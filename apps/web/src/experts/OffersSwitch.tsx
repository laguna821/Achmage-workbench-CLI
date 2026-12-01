import { useEffect, useState } from "react";
import type { Api } from "../api.ts";
import { errorLine } from "../team/team-api.ts";
import { expertsApi, missingRoute } from "./experts-api.ts";

// 「전문가의 제안을 메신저로 받기」 (0.5.7 D2): one switch, read from `Snapshot.offers.messenger` when the window has it and
// from the route otherwise, written through `POST /api/bots/offers/settings`. Shown in 설정 › 메신저 and in the 전문가
// place's ⋯ menu. Off: the proposals still wait on the PC (지금 and the expert's page), nothing goes to the messenger.

export function OffersSwitch({ api, initial, compact = false }: { api: Api; initial?: boolean | null; compact?: boolean }) {
  const [on, setOn] = useState<boolean | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [absent, setAbsent] = useState(false);
  useEffect(() => {
    let live = true;
    void expertsApi(api).offerSettings().then((answer) => { if (live) setOn(answer.messenger); }, (error) => { if (live) { if (missingRoute(error)) setAbsent(true); else setLine(errorLine(error)); } });
    return () => { live = false; };
  }, [api]);
  if (absent || api.isRemote) return null;
  const change = (next: boolean) => {
    setBusy(true); setLine(null);
    void expertsApi(api).setOfferSettings(next).then((answer) => setOn(answer.messenger), (error) => setLine(errorLine(error))).finally(() => setBusy(false));
  };
  return (
    <div className={`experts-offers-switch${compact ? " compact" : ""}`} data-offers-switch="">
      <label className="experts-switch-row">
        <input type="checkbox" role="switch" checked={on === true} disabled={on === null || busy} aria-busy={busy || undefined} onChange={(event) => change(event.target.checked)} />
        <span>전문가의 제안을 메신저로 받기</span>
      </label>
      {!compact ? <p className="team-muted experts-switch-hint">켜 두면 전문가가 찾은 사안의 계획이 준비됐을 때 「이런 프로젝트를 만들까요?」가 짝지은 메신저로 갑니다. 꺼도 제안은 PC의 지금과 전문가 화면에 남습니다.</p> : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </div>
  );
}
