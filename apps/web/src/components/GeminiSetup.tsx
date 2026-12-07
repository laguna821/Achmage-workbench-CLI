import type { ProviderStatus } from "@workbench/contracts";
import { EngineMark } from "./EngineMark.tsx";
import { PathDetail, SettingsRow, SettingsSwitch } from "./SettingsSheet.tsx";

// 설정 › AI 엔진 › Gemini (0.5.6, notice and switch 0.5.7): Workbench as an ACP client of the person's installed
// Antigravity CLI. Study § G (binding): say what it is (rule 11); agy signs in by itself in a terminal tab the person
// sees (rule 3); install only by running Google's installer in a visible terminal (rule 9). Subscription login only
// (the owner, 2026-11-21): one way in — 'Google 계정으로 로그인', agy's own sign-in, a personal or a company
// Google account (agy decides) — always behind the one-time acknowledgement. No API key, no Cloud project.
// 0.5.7 (Google's terms § 6 of 2026-12-01, ux/backlog-057.md § 4): the notice says what the terms now permit and
// what Workbench never does; the switch "예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기" (default on).

export type GeminiActions = {
  /** Save the acknowledgement or the switch; the gateway answers with the new status. */
  settings(patch: { googleOptIn?: boolean; unattended?: boolean }): void;
  /** 설치 / 로그인: a terminal tab running Google's installer or `agy acp --login`. */
  terminal(action: "install" | "update" | "login"): void;
  refresh(): void;
  openUrl(url: string): void;
};

/** Rule 11, word for word. */
export const GEMINI_WHAT_IT_IS = "Gemini는 이 컴퓨터에 설치된 Google 공식 Antigravity CLI를 사용합니다. Google이 보증하는 연동은 아닙니다. 개인 계정 사용 조건은 Google 약관을 따릅니다.";
/**
 * What Google's terms (§ 6, as of 2026-12-01) permit and what Workbench never does, in plain words (0.5.7). Google's
 * FAQ and terms are linked beside it.
 */
export const GEMINI_NOTICE = "Workbench는 이 컴퓨터에 설치된 Antigravity CLI를 고치지 않고 그대로, Google이 안내하는 방식(ACP)으로 실행합니다. Google 약관(6조)은 이렇게 쓰는 것을 허용하며, 예약 작업이나 다른 AI가 넘겨준 일에 쓰는 것도 허용합니다. Workbench는 Google 로그인 정보나 토큰을 읽지 않고, Antigravity를 고치지 않으며, 한 계정을 여러 사람이 함께 쓰게 하지 않습니다. Google이 약관 위반으로 판단하면 Antigravity 사용이 정지될 수 있고(이의 제기 가능), 약관에 따르면 Google 계정 전체에는 영향이 없습니다.";
/** Under the one-time acknowledgement: what Gemini is still not used for. */
export const GEMINI_OPTIN_HINT = "문서 AI와 웹 AI에는 아직 쓰지 않습니다(Claude, Codex만).";
/** 설정 › AI 엔진 › Gemini's switch (0.5.7, default on), and its one sentence. */
export const GEMINI_UNATTENDED_LABEL = "예약 · 자동 실행 · 다른 대화가 넘기는 일에도 쓰기";
export const GEMINI_UNATTENDED_HINT = "끄면 사람이 직접 보내는 요청에만 쓰고, 예약과 자동 실행, 다른 대화가 넘기는 일은 거절합니다.";
/** One way to sign in: agy's own, with whatever Google account the person has. */
export const GEMINI_ONE_LOGIN = "구독 로그인만 씁니다. 개인 계정이든 회사 계정이든 agy의 로그인 창에서 고르며, API 키는 쓰지 않습니다.";
/** Google blocked the account (agy said so; study § H). */
export const GEMINI_SUSPENDED_LINE = "Google이 이 계정의 Antigravity 사용을 막았습니다.";
/** agy works from 1.5.2; 1.5.16 or later is recommended (it updates itself: no Workbench updater). */
export const GEMINI_RECOMMEND = "Antigravity CLI를 1.5.16 이상으로 올리면 연결이 더 안정적입니다. 업데이트를 눌러 호환되는 버전을 설치하세요.";

export function geminiState(status: ProviderStatus | undefined): { text: string; tone: "" | "ok" | "warn" } {
  const gemini = status?.gemini;
  if (!status) return { text: "확인 중", tone: "" };
  if (!status.installed) return { text: "이 컴퓨터에 없음", tone: "warn" };
  if (gemini?.versionOk === false) return { text: "업데이트 필요", tone: "warn" };
  if (gemini?.suspended) return { text: "사용 막힘", tone: "warn" };
  if (!gemini?.googleOptIn) return { text: "동의 필요", tone: "warn" };
  if (status.loggedIn === false) return { text: "로그인 필요", tone: "warn" };
  if (status.loggedIn === null) return { text: "첫 대화에서 확인", tone: "" };
  return { text: "로그인됨", tone: "ok" };
}

export function GeminiCard({ status, actions }: { status: ProviderStatus | undefined; actions: GeminiActions }) {
  const gemini = status?.gemini ?? null;
  const state = geminiState(status);
  const installed = Boolean(status?.installed);
  const old = gemini?.versionOk === false;
  const optedOut = !gemini?.googleOptIn;
  const blocked = gemini?.suspended ?? null;
  const needsLogin = installed && !old && !optedOut && !blocked && status?.loggedIn === false;
  // The engine rows' pattern (설정 › AI 엔진, 0.5.6 round 2): 로그인 when signed out, 로그인 상태 확인 when unknown,
  // 다른 계정으로 다시 로그인 when signed in (agy's terminal sign-in again). No 로그아웃: agy documents no logout
  // command (only `/logout` inside its own interactive session) and its ACP offers none. 다시 확인 looks for agy
  // again after Google's installer ran in its terminal.
  const find = <button type="button" className="button small" onClick={actions.refresh}>다시 확인</button>;
  const check = <button type="button" className="button small" onClick={actions.refresh}>로그인 상태 확인</button>;
  const signedIn = installed && !old && !optedOut && status?.loggedIn === true;
  const update = <button type="button" className="button small" onClick={() => actions.terminal("update")}>Antigravity CLI 업데이트</button>;
  const control = !status ? null : !installed ? <>{find}<button type="button" className="button small primary" onClick={() => actions.terminal("install")}>Antigravity CLI 설치</button></>
    : old ? <>{find}{update}</>
    : optedOut ? null
    : blocked ? check
    : needsLogin || status.loggedIn === null ? <>{check}<button type="button" className="button small primary" onClick={() => actions.terminal("login")}>Google 계정으로 로그인</button></>
    : null;
  const hint = !status ? "이 컴퓨터에서 찾는 중입니다."
    : !installed ? "이 컴퓨터에서 Antigravity CLI(agy)를 찾지 못했습니다. 설치 단추는 Google 공식 설치 프로그램을 터미널 탭에서 실행합니다. 종료하면 설치 상태를 다시 확인합니다."
    : old ? status.error ?? `Antigravity CLI ${gemini?.minVersion ?? "1.5.2"} 이상이 필요합니다. 터미널에서 agy를 한 번 실행하면 스스로 업데이트합니다.`
    : optedOut ? "Gemini를 쓰려면 아래 안내를 읽고 동의해 주세요."
    : blocked ? `${GEMINI_SUSPENDED_LINE} Workbench는 다시 시도하지 않습니다. 이의 제기는 Google에 직접 합니다.`
    : needsLogin ? "로그인 단추는 터미널 탭에서 agy acp --login을 실행합니다. 브라우저나 코드 입력은 agy가 직접 안내합니다. 종료하면 로그인 상태를 다시 확인합니다."
    : status.loggedIn ? "이 컴퓨터에서 찾았습니다. Google 계정으로 씁니다."
    : "이 컴퓨터에서 찾았습니다. 로그인 상태는 첫 Gemini 대화에서 확인합니다.";
  return <div className="setup-engine gemini-setup" data-provider="gemini">
    <SettingsRow mark={<EngineMark provider="gemini" size={16} />} label="Gemini" state={state} hint={hint} control={<>{control}{installed && !old ? update : null}</>}
      detail={<>
        <p className="settings-note gemini-what">{GEMINI_WHAT_IT_IS}</p>
        <p className="settings-note">{GEMINI_ONE_LOGIN}</p>
        <div className="gemini-optin" role="group" aria-label="Gemini 사용 동의">
          <p className="setup-hint gemini-notice">{GEMINI_NOTICE}</p>
          <p className="setup-hint">
            <button type="button" className="text-button" onClick={() => actions.openUrl(gemini?.links.faq ?? "https://antigravity.google/docs/faq")}>Google FAQ 보기</button>{" "}
            <button type="button" className="text-button" onClick={() => actions.openUrl(gemini?.links.terms ?? "https://antigravity.google/terms")}>Google 약관 보기</button>
          </p>
          <SettingsRow className="gemini-optin-row" label="위 내용을 읽었고 내 Google 계정으로 씁니다" hint={GEMINI_OPTIN_HINT}
            control={<SettingsSwitch label="위 내용을 읽었고 내 Google 계정으로 씁니다" checked={Boolean(gemini?.googleOptIn)} onChange={(next) => actions.settings({ googleOptIn: next })} />} />
        </div>
        {gemini ? <SettingsRow className="gemini-unattended-row" label={GEMINI_UNATTENDED_LABEL} hint={GEMINI_UNATTENDED_HINT}
          control={<SettingsSwitch label={GEMINI_UNATTENDED_LABEL} checked={gemini.unattended !== false} onChange={(next) => actions.settings({ unattended: next })} />} /> : null}
        {blocked ? <div className="setup-hint warn" role="status"><p>{GEMINI_SUSPENDED_LINE}</p>{blocked.appeal ? <button type="button" className="text-button" onClick={() => actions.openUrl(blocked.appeal!)}>Google에 이의 제기</button> : null}</div> : null}
        {installed && !old && gemini?.versionRecommended === false ? <p className="setup-hint">{GEMINI_RECOMMEND}</p> : null}
        {status?.account && status.loggedIn ? <p className="settings-note">{status.account}</p> : null}
        {signedIn ? <div className="setup-account-keys">
          <button type="button" className="text-button" onClick={() => actions.terminal("login")}>다른 계정으로 다시 로그인</button>
        </div> : null}
        {status?.loggedIn ? <p className="settings-note">사용 한도(5시간, 주간)는 agy가 Workbench에 알려 주지 않습니다. 대화 창에 /usage를 보내면 agy가 직접 답합니다. 대화가 차지하는 맥락 크기는 대화 아래에 보입니다.</p> : null}
        {gemini?.strippedVars.length ? <div className="setup-hint">API 키, Cloud 프로젝트, ADC 같은 환경 변수는 agy에 넘기지 않습니다(요금이 따로 나가지 않도록).<PathDetail value={gemini.strippedVars.join(", ")} label="자세히" /></div> : null}
        {!installed && gemini ? <PathDetail value={gemini.installCommand} label="설치 명령 보기" /> : null}
        {installed && status ? <PathDetail value={[status.version ? `판 ${status.version}` : "", status.binary ?? ""].filter(Boolean).join("\n")} label="찾은 위치 보기" /> : null}
      </>} />
  </div>;
}
