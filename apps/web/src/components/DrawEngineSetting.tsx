import { useEffect, useState } from "react";
import { DRAW_ENGINE_LABEL, PROVIDER_LABEL, quotaLine, type DrawEngine, type DrawEngineSetting, type DrawEngineView } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { SettingsRow } from "./SettingsSheet.tsx";
import { Segmented, type SegmentOption } from "./ui/Hig.tsx";

// 0.6.3 G3: 설정 › AI 엔진 › 그림 — which engine draws: one common value and one per conversation engine. Claude has no
// image model, so its pictures are always drawn by another engine. An engine that cannot draw now cannot be picked
// (its reason is said below); a value already set to it stays, and the conversation's card asks before using the other.

const ENGINE_HINT = "자동: 대화의 엔진이 그릴 수 있으면 그 엔진이 그립니다(Gemini 대화는 Gemini, Codex 대화는 Codex). Claude 대화는 그릴 수 있는 엔진이 둘이면 처음 그릴 때 한 번 묻고 그 답을 기억합니다.";

export function DrawEngineRows({ api }: { api: Pick<Api, "request"> }) {
  const [view, setView] = useState<DrawEngineView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.request<DrawEngineView>("GET", "/api/draw-engine").then((next) => { if (live) setView(next); }, (error: Error) => { if (live) setProblem(error.message); });
    return () => { live = false; };
  }, [api]);
  if (!view) return problem ? <p className="settings-note" role="alert">{problem}</p> : <p className="settings-note">불러오는 중…</p>;
  const save = (patch: Partial<DrawEngineSetting>) => {
    setProblem(null);
    void api.request<DrawEngineView>("PUT", "/api/draw-engine", { setting: { ...view.setting, ...patch } }).then(setView, (error: Error) => setProblem(error.message));
  };
  const engine = (value: DrawEngine): SegmentOption<DrawEngine> => ({ value, label: value === "codex" ? "Codex" : DRAW_ENGINE_LABEL[value], disabled: !view.able[value], ...(view.why[value] ? { title: view.why[value] } : { title: DRAW_ENGINE_LABEL[value] }) });
  const quota = quotaLine(view.quota);
  return <>
    <SettingsRow label="그림을 그릴 엔진" hint={ENGINE_HINT}
      control={<Segmented<"auto" | DrawEngine> label="그림을 그릴 엔진" className="theme-choice" value={view.setting.common} onChange={(common) => save({ common })} options={[{ value: "auto", label: "자동" }, engine("gemini"), engine("codex")]} />} />
    {(["claude", "codex", "gemini"] as const).map((provider) => (
      <SettingsRow key={provider} className="settings-subrow" label={`${PROVIDER_LABEL[provider]} 대화`}
        control={<Segmented<"common" | DrawEngine> label={`${PROVIDER_LABEL[provider]} 대화의 그림 엔진`} className="theme-choice" value={view.setting[provider]} onChange={(value) => save({ [provider]: value })} options={[{ value: "common", label: "공통을 따름" }, engine("gemini"), engine("codex")]} />} />
    ))}
    {(["gemini", "codex"] as const).flatMap((value) => (view.why[value] ? [<p key={value} className="settings-note">{view.why[value]}</p>] : []))}
    {quota ? <p className="settings-note">{quota} (agy가 알려 준 값)</p> : null}
    <p className="settings-note">Gemini는 Antigravity 구독 한도를, Codex는 ChatGPT 그림 한도를 씁니다. Gemini가 그린 그림의 모델 이름은 agy가 알려 주지 않아 「Gemini가 그림」으로만 적습니다.</p>
    {problem ? <p className="settings-note" role="alert">{problem}</p> : null}
  </>;
}
