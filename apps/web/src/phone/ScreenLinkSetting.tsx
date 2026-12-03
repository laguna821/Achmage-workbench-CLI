import { useEffect, useState } from "react";
import type { Api } from "../api.ts";
import { featureError } from "../components/FeatureDialog.tsx";
import { SettingsGroup, SettingsRow } from "../components/SettingsSheet.tsx";
import { Segmented } from "../components/ui/Hig.tsx";

// 0.5.8 54c (review F8) — 설정 › 메신저: whether a card message carries 「화면에서 열기」, the phone screen's address. Off
// unless the person turns it on: when on, that address goes to the messenger's servers (and, in a Slack channel, to
// whoever is in it). Read and written through /api/channels/screen-link (the PC's own route; never a phone's).

export const SCREEN_LINK_ROW = "카드에 '화면에서 열기' 링크 넣기";
export const SCREEN_LINK_HINT = "휴대폰 화면의 주소가 메신저로 전송됩니다. 켜면 카드마다 그 카드를 휴대폰 화면(테일스케일)에서 여는 링크가 붙습니다. 끄면 주소는 메신저로 나가지 않습니다.";

export function ScreenLinkSetting({ api }: { api: Api }) {
  const [on, setOn] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void api.request<{ on: boolean }>("GET", "/api/channels/screen-link").then((value) => { if (live) setOn(value?.on === true); }).catch(() => undefined);
    return () => { live = false; };
  }, [api]);
  const choose = (next: "on" | "off") => {
    setError("");
    void api.request<{ on: boolean }>("POST", "/api/channels/screen-link", { on: next === "on" }).then((value) => setOn(value.on), (reason) => setError(featureError(reason)));
  };
  return <>
    <SettingsGroup><SettingsRow label={SCREEN_LINK_ROW} hint={SCREEN_LINK_HINT}
      control={<Segmented label={SCREEN_LINK_ROW} value={on ? "on" : "off"} onChange={choose} options={[{ value: "off", label: "끔" }, { value: "on", label: "켬" }]} />} /></SettingsGroup>
    {error ? <p className="notice notice-error" role="alert">{error}</p> : null}
  </>;
}
