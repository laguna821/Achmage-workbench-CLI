import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ChannelKind, ChannelsState, ConnectionsView, DocumentTools, PersonalAnswer, PersonalPicks, Provider, ProviderStatus } from "@workbench/contracts";
import { PersonalToolsChoice } from "./PersonalToolsQuestion.tsx";
import type { Api } from "../api.ts";
import type { PaletteChoice, ThemePref } from "../theme.ts";
import { DEFAULT_SET } from "../styles/atlas-sets.ts";
import { createOnboardingModel, type OnboardingStepId } from "../../../../vendor/paseo/onboarding/model.ts";
import { isImeComposingKeyboardEvent } from "../../../../vendor/paseo/mobile-web/keyboard-ime.ts";
import { PALETTES, PALETTE_CREDIT } from "./AppearanceSheet.tsx";
import { EngineCard, type EngineActions } from "./EngineSetup.tsx";
import { GeminiCard, type GeminiActions } from "./GeminiSetup.tsx";
import { Icon } from "./Icon.tsx";
import { restoreSurfaceFocus } from "./controls/menu-navigation.ts";
import { usePkm } from "./pkm/PkmContext.tsx";
import { MESSENGER_NEEDS } from "./phone-words.ts";
import { BookmarkImportStep } from "./BookmarkImport.tsx";
import "../styles/onboarding.css";

// The first run (atlas-look, 2026-11-15, the owner: "온보딩 설정화면 가운데 뜨는 화면도 atlas랑 거의 똑같이"):
// ONE panel in the centre of the window over the dimmed, inert shell — the steps listed on its left, the
// step on its right, the keys at the right pane's foot — and only three steps: 화면 (밝기 and 색 조합),
// AI 엔진 (Claude and Codex as rows), 휴대폰 메신저 (텔레그램 / Slack, 건너뛰기 always there). Everything
// the earlier steps offered stays in 설정 (the first project: the empty list's 새 프로젝트). The gate
// (prefs.onboarding) and the Paseo visit model stay; steps the model has that are not shown are passed over.
// 0.5.1 (the owner, 2026-11-16): a FOURTH step after 휴대폰 메신저 — 즐겨찾기, the browsers found on this PC,
// one key each. The model has no such step, so it is kept here (`extra`) while the model stands on its
// last step (phone); a phone joined to another PC has no web tabs and is not shown it.

export { toolState } from "./Connections.tsx";

/** The steps a person sees, in order (the model's "projects" and "orchestration" are passed over). */
const SHOWN: OnboardingStepId[] = ["appearance", "providers", "phone"];
// 0.6.2 C: "tools" (쓰던 도구) follows AI 엔진 when the person's own tools were found and never answered about; like
// 즐겨찾기 it is kept here (the model has no such step), while the model stands on "providers".
type ShownStep = OnboardingStepId | "bookmarks" | "tools";
const STEP_LABELS: Record<ShownStep, string> = {
  appearance: "화면", providers: "AI 엔진", projects: "첫 프로젝트", orchestration: "문서 도구", phone: "휴대폰 메신저", bookmarks: "즐겨찾기", tools: "쓰던 도구",
};
const THEMES: { id: ThemePref; label: string; icon: "sun" | "moon" | "settings" }[] = [
  { id: "light", label: "밝게", icon: "sun" },
  { id: "dark", label: "어둡게", icon: "moon" },
  { id: "system", label: "시스템 따라", icon: "settings" },
];
// Two independent rows (the owner: both can be connected at once): each says its own state and has its own key.
const MESSENGERS: { id: ChannelKind; label: string; hint: string }[] = [
  { id: "telegram", label: "텔레그램", hint: "봇 하나를 만들어 이 PC와 잇습니다." },
  { id: "slack", label: "Slack", hint: "내 Slack에 앱 하나를 만들어 이 PC와 잇습니다." },
];
const ready = (status: ProviderStatus | undefined) => Boolean(status?.installed && status.loggedIn);

export type OnboardingProps = {
  gemini?: GeminiActions;
  providers: Partial<Record<Provider, ProviderStatus>>;
  tools: DocumentTools | null;
  engineActions: EngineActions;
  onRefresh(): void;
  onInstallIeum(): void;
  onDone(): void;
  api?: Api;
  hostLabel?: string;
  /** Keep the same original step visit while an existing setup dialog (설정 › 메신저) is in front. */
  suspended?: boolean;
  themePref?: ThemePref;
  onTheme?(pref: ThemePref): void;
  /** The chosen light and dark sets; the two keys here are the default pair and Workbench (every set: 설정 › 화면). */
  palette?: PaletteChoice;
  onPalette?(palette: PaletteChoice): void;
  /** Hands over to 설정 › 메신저 for that messenger (its own wizard); the first run comes back when it closes. */
  onOpenMessenger?(kind: ChannelKind): void;
  /** 0.6.2 C: the person's own tools — the step shows when `view.ask`; the answer is sent when the person goes on. */
  personal?: { view: ConnectionsView | null; answer(answer: PersonalAnswer, picks?: PersonalPicks): Promise<void> };
};

/** Original Paseo visit fencing and completion model; Workbench owns the existing settings/actions. */
export function Onboarding({ providers, gemini, engineActions, onRefresh, onDone, api, hostLabel = "현재 PC", suspended = false, themePref = "system", onTheme, palette = DEFAULT_SET, onPalette, onOpenMessenger, personal }: OnboardingProps) {
  const pkm = usePkm();
  const effectiveSuspended = suspended || Boolean(pkm.dialog);
  const done = useRef(onDone); done.current = onDone;
  const refreshAction = useRef(onRefresh); refreshAction.current = onRefresh;
  const [model] = useState(() => createOnboardingModel({ storage: {
    // App already gates first-run/reopen with its existing prefs.onboarding; no second record.
    isCompleted: async () => false,
    markCompleted: async () => done.current(),
  } }));
  const flow = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const surface = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null), backdrop = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void model.ready.then(() => { if (active) model.reopen(hostLabel, { includePhoneStep: true }); });
    return () => { active = false; };
  }, [model, api]);
  const raw = flow.status === "open" ? flow.steps[flow.stepIndex]! : null;
  // The model may stand on a step not shown here: it is passed over, forwards.
  useEffect(() => { if (raw && !SHOWN.includes(raw)) model.goTo("phone"); }, [raw, model]);
  // The fourth step: on while the model stands on its last (phone); gone when the first run closes.
  const [extra, setExtra] = useState(false);
  const withBookmarks = !api?.isRemote;
  // 0.6.2 C: 쓰던 도구, once the question applies (kept in the list after it is answered, so the steps do not move).
  const [toolsStep, setToolsStep] = useState(false), [toolsSeen, setToolsSeen] = useState(false);
  const [toolsChoice, setToolsChoice] = useState<{ answer: PersonalAnswer; picks: PersonalPicks | null }>({ answer: "yes", picks: null });
  useEffect(() => { if (personal?.view?.ask) setToolsSeen(true); }, [personal?.view?.ask]);
  const withTools = toolsSeen && Boolean(personal);
  const steps: ShownStep[] = [...SHOWN.slice(0, 2), ...(withTools ? ["tools" as const] : []), ...SHOWN.slice(2), ...(withBookmarks ? ["bookmarks" as const] : [])];
  useEffect(() => { if (flow.status !== "open" || raw !== "phone") setExtra(false); }, [flow.status, raw]);
  useEffect(() => { if (flow.status !== "open" || raw !== "providers") setToolsStep(false); }, [flow.status, raw]);
  const step: ShownStep | null = raw && SHOWN.includes(raw) ? (extra && raw === "phone" && withBookmarks ? "bookmarks" : toolsStep && raw === "providers" && withTools ? "tools" : raw) : null;
  const index = step ? steps.indexOf(step) : 0;
  const shown = !effectiveSuspended && flow.status === "open" && step !== null;
  // 휴대폰 메신저: what is connected now, read again whenever the step is in front (e.g. back from 설정 › 메신저).
  const [channels, setChannels] = useState<ChannelsState | null>(null);
  useEffect(() => {
    if (!shown || step !== "phone" || !api) return;
    let live = true;
    void api.request<ChannelsState>("GET", "/api/channels").then(next => { if (live) setChannels(next); }).catch(() => undefined);
    return () => { live = false; };
  }, [shown, step, api]);
  // The first run holds the focus (design review I1): everything beside it and under it — the rail,
  // the list, the panes and their composer — is inert while it is up, so Tab, a screen reader and a
  // stray autofocus stay inside the panel. Only what this sets is taken back.
  useLayoutEffect(() => {
    const root = backdrop.current;
    if (!shown || !root) return;
    const marked: Element[] = [];
    for (let node: Element | null = root; node && node !== document.body && node.parentElement; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node || sibling.hasAttribute("inert") || sibling.tagName === "SCRIPT") continue;
        sibling.setAttribute("inert", ""); marked.push(sibling);
      }
    }
    return () => marked.forEach((element) => element.removeAttribute("inert"));
  }, [shown]);
  useLayoutEffect(() => {
    if (effectiveSuspended || flow.status !== "open") return;
    const opener = document.activeElement, dialog = surface.current;
    heading.current?.focus({ preventScroll: true });
    // A view under it that focuses its own field after mounting does not take the focus away.
    const again = requestAnimationFrame(() => {
      if (!(document.activeElement instanceof Node) || !dialog?.contains(document.activeElement)) heading.current?.focus({ preventScroll: true });
    });
    return () => { cancelAnimationFrame(again); restoreSurfaceFocus(opener, dialog); };
  }, [effectiveSuspended, step]);
  useEffect(() => {
    if (effectiveSuspended || flow.status !== "open") return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposingKeyboardEvent(event) || event.defaultPrevented) return;
      if (!(event.target instanceof Node) || !surface.current?.contains(event.target)) return;
      event.preventDefault(); event.stopPropagation(); void model.complete();
    };
    const refresh = () => { if (document.visibilityState === "visible") refreshAction.current(); };
    window.addEventListener("keydown", key); window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    refreshAction.current();
    return () => {
      window.removeEventListener("keydown", key); window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [model, effectiveSuspended, flow.status]);
  if (flow.status !== "open" || effectiveSuspended || !step) return null;
  const last = index === steps.length - 1;
  const show = (id: ShownStep) => {
    if (id === "bookmarks") { setToolsStep(false); model.goTo("phone"); setExtra(true); }
    else if (id === "tools") { setExtra(false); model.goTo("providers"); setToolsStep(true); }
    else { setExtra(false); setToolsStep(false); model.goTo(id); }
  };
  // 쓰던 도구: going on sends the chosen answer (예 unless changed); leaving the first run there is 나중에 — it was asked.
  const answerTools = (answer: PersonalAnswer, picks?: PersonalPicks | null) => { if (personal?.view?.ask) void personal.answer(answer, picks ?? undefined).catch(() => undefined); };
  const next = () => { if (step === "tools") answerTools(toolsChoice.answer, toolsChoice.picks); return last ? model.next(flow.visit) : show(steps[index + 1]!); };
  const back = () => show(steps[index - 1]!);
  const finish = () => { if (step === "tools") answerTools("later"); void model.complete(); };
  const anyEngine = ready(providers.claude) || ready(providers.codex) || ready(providers.gemini);
  // One filled key per step (I2): with no engine ready the engine rows' keys are the way on, so 'AI 없이 계속' is quiet.
  const quietNext = step === "providers" && !anyEngine;

  return <div ref={backdrop} className="onboarding-backdrop onboarding-first" role="dialog" aria-modal="true" aria-labelledby="onboarding-title" onKeyDown={event => {
    if (event.key !== "Tab") return;
    const nodes = [...(surface.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]') ?? [])].filter(node => node.getClientRects().length > 0);
    const first = nodes[0], lastNode = nodes.at(-1);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) { event.preventDefault(); lastNode?.focus(); }
    else if (!event.shiftKey && document.activeElement === lastNode) { event.preventDefault(); first?.focus(); }
  }}>
    <div className="onboarding" ref={surface}>
      <nav className="onboarding-side" aria-label="처음 설정">
        <p className="onboarding-side-head">처음 설정</p>
        <ol className="onboarding-steps" aria-label="처음 설정 단계">
          {steps.map((id, at) => <li key={id} className={at === index ? "active" : at < index ? "done" : ""}>
            <button type="button" aria-current={at === index ? "step" : undefined} onClick={() => show(id)}>
              <span className="onboarding-step-no" aria-hidden>{at < index ? <Icon name="check" size={12} /> : at + 1}</span>{STEP_LABELS[id]}
            </button>
          </li>)}
        </ol>
        <p className="onboarding-side-note">모두 나중에 설정에서 바꿀 수 있습니다.</p>
      </nav>
      <section className="onboarding-pane">
        <div className="onboarding-page">
          <p className="onboarding-count">{index + 1} / {steps.length}, {STEP_LABELS[step]}</p>
          {step === "appearance" ? <>
            <h2 id="onboarding-title" ref={heading} tabIndex={-1}>화면을 고르세요</h2>
            <p className="onboarding-lead">고르면 바로 바뀝니다. 나중에 설정 › 화면에서 바꿀 수 있습니다.</p>
            <div className="onboarding-look">
              <div className="onboarding-look-choices">
                <p className="onboarding-group-head" id="onboarding-theme-head">밝기</p>
                <div className="onboarding-tiles three" role="radiogroup" aria-labelledby="onboarding-theme-head">
                  {THEMES.map(theme => <button key={theme.id} type="button" role="radio" aria-checked={themePref === theme.id} className={`onboarding-tile${themePref === theme.id ? " chosen" : ""}`} onClick={() => onTheme?.(theme.id)}>
                    <Icon name={theme.icon} size={18} /><span>{theme.label}</span>
                  </button>)}
                </div>
                <p className="onboarding-group-head" id="onboarding-palette-head">색 조합</p>
                <div className="onboarding-tiles" role="radiogroup" aria-labelledby="onboarding-palette-head">
                  {PALETTES.map(choice => { const on = palette.light === choice.choice.light && palette.dark === choice.choice.dark; return <button key={choice.id} type="button" role="radio" aria-checked={on} className={`onboarding-tile${on ? " chosen" : ""}`} onClick={() => onPalette?.(choice.choice)}>
                    <span className={`onboarding-swatch swatch-${choice.id}`} aria-hidden><i /><i /><i /></span><span>{choice.label}</span>
                  </button>; })}
                </div>
                <p className="onboarding-credit">{PALETTE_CREDIT}</p>
              </div>
              {/* The live preview: the shell's own tokens, so it is whatever was just chosen. */}
              <span className="onboarding-preview" role="img" aria-label="고른 화면 미리 보기">
                <span className="onboarding-preview-rail"><i className="current" /><i /><i /></span>
                <span className="onboarding-preview-list"><i className="current" /><i /><i /></span>
                <span className="onboarding-preview-work"><i /><i /><i className="key" /></span>
              </span>
            </div>
          </> : null}
          {step === "providers" ? <>
            <h2 id="onboarding-title" ref={heading} tabIndex={-1}>AI 엔진에 로그인하세요</h2>
            <p className="onboarding-lead">Claude, Codex, Gemini 중 사용할 엔진을 연결하세요. 하나만 연결해도 됩니다.</p>
            <div className="onboarding-engines">
              {(["claude", "codex"] as const).map(provider => <EngineCard key={provider} provider={provider} status={providers[provider]} actions={engineActions} />)}
              {gemini ? <GeminiCard status={providers.gemini} actions={gemini} /> : null}
            </div>
            <p className="onboarding-note">로그인은 각 엔진의 로그인 페이지에서 하며, 암호를 이 앱에 넣지 않습니다. <button type="button" className="text-button" onClick={onRefresh}>다시 확인</button></p>
          </> : null}
          {step === "tools" && personal?.view ? <>
            <h2 id="onboarding-title" ref={heading} tabIndex={-1}>쓰던 도구를 Workbench에서도 쓸까요?</h2>
            {personal.view.ask ? <PersonalToolsChoice view={personal.view} value={toolsChoice} onChange={setToolsChoice} />
              : <p className="onboarding-lead">{personal.view.choice.answer === "later" ? "나중에로 두었습니다. 설정 › 연결에서 언제든 켭니다." : "골랐습니다. 설정 › 연결에서 서버마다 바꿀 수 있습니다."}</p>}
          </> : null}
          {step === "phone" ? <>
            <h2 id="onboarding-title" ref={heading} tabIndex={-1}>휴대폰 메신저로도 쓰기</h2>
            <p className="onboarding-lead">밖에서 휴대폰 메신저로 이 PC의 AI에게 일을 시키고 결과를 받습니다. {MESSENGER_NEEDS} 지금 하지 않아도 됩니다. 휴대폰에서 작업실 화면을 그대로 열고 싶다면 나중에 설정 › 휴대폰과 다른 기기의 ‘테일스케일로 연결’을 쓰세요.</p>
            <ul className="onboarding-ways">
              {MESSENGERS.map(way => {
                const bot = channels?.bots.find(entry => entry.kind === way.id);
                const name = bot ? (bot.kind === "slack" ? bot.appName || bot.name : bot.username ? `@${bot.username}` : bot.name) : "";
                return <li key={way.id} data-messenger={way.id}><div><strong>{way.label} <span className={`onboarding-way-state${bot ? " on" : ""}`}>{bot ? `연결됨${name ? `, ${name}` : ""}` : "연결 안 됨"}</span></strong><span>{way.hint}</span></div>
                  {onOpenMessenger ? <button type="button" className="button small" aria-label={`${way.label} ${bot ? "열기" : "연결하기"}`} onClick={() => onOpenMessenger(way.id)}>{bot ? "열기" : "연결하기"}</button> : null}</li>;
              })}
            </ul>
            <p className="onboarding-note">{onOpenMessenger ? "설정 › 메신저가 열리고, 닫으면 이 안내로 돌아옵니다." : "이 PC의 앱에서 설정 › 메신저로 연결합니다."}</p>
          </> : null}
          {step === "bookmarks" ? <>
            <h2 id="onboarding-title" ref={heading} tabIndex={-1}>쓰던 즐겨찾기 가져오기</h2>
            <p className="onboarding-lead">쓰던 브라우저의 즐겨찾기를 가져오면 웹 탭의 주소 바로 아래 즐겨찾기 줄에 나옵니다. 지금 하지 않아도 됩니다.</p>
            <BookmarkImportStep api={api} />
          </> : null}
        </div>
        <div className="onboarding-actions">
          {index > 0 ? <button type="button" className="text-button" onClick={back}>이전</button> : null}<span className="spacer" />
          <button type="button" className="text-button" onClick={finish}>{last ? "건너뛰기" : "나중에 설정"}</button>
          <button type="button" className={quietNext ? "button" : "button primary"} onClick={next}>{last ? "시작하기" : quietNext ? "AI 없이 계속" : "다음"}</button>
        </div>
      </section>
    </div>
  </div>;
}
