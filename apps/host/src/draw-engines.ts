import { resolveDrawEngine, type DrawEngine, type DrawEngineResolution, type DrawEngineSetting, type ProviderStatus, type Session } from "@workbench/contracts";

// 0.6.3 G3: which engines can draw on this computer now, and who draws one conversation's pictures (설정 › AI 엔진 ›
// 그림을 그릴 엔진, resolved by the shared `resolveDrawEngine`). Codex draws with GPT Image on the person's ChatGPT login;
// Gemini with agy's own image subagent on the person's Google login (subscription only, the official `agy acp`).

/** Why Codex cannot draw now, or null (as far as Codex has said: not knowing counts as able). */
export function codexDrawUnavailable(codex: ProviderStatus | null | undefined): string | null {
  if (!codex?.installed) return "이 컴퓨터에 Codex가 없어 그림을 그릴 수 없습니다(그림은 Codex가 GPT Image로 그립니다). 설정 › AI 엔진에서 Codex를 설치하고 로그인해 주세요.";
  if (codex.imageGeneration === false) return "이 컴퓨터의 Codex에서는 그림 기능을 쓸 수 없습니다(Codex가 이미지 생성을 지원하지 않는다고 알렸습니다). 설정 › AI 엔진에서 Codex 로그인과 버전을 확인해 주세요.";
  return null;
}

/** Why Gemini (agy) cannot draw now, or null: installed, switched on by the person, a recent enough agy, signed in, not blocked. */
export function geminiDrawUnavailable(gemini: ProviderStatus | null | undefined): string | null {
  if (!gemini?.installed) return "이 컴퓨터에 Gemini(agy)가 없어 Gemini로 그릴 수 없습니다. 설정 › AI 엔진 › Gemini에서 설치해 주세요.";
  const setup = gemini.gemini;
  // Only once the person switched Gemini on (subscription sign-in through agy, the owner's rule of 2026-11-21).
  if (setup?.googleOptIn !== true) return "Gemini 사용이 꺼져 있어 Gemini로 그릴 수 없습니다. 설정 › AI 엔진 › Gemini에서 켜 주세요.";
  if (setup?.suspended) return "Google이 이 계정의 Antigravity 사용을 막아 Gemini로 그릴 수 없습니다.";
  if (setup?.versionOk === false) return "agy 판이 낮아 Gemini로 그릴 수 없습니다. 설정 › AI 엔진 › Gemini에서 업데이트해 주세요.";
  if (gemini.loggedIn === false) return "agy에 로그인하지 않아 Gemini로 그릴 수 없습니다. 설정 › AI 엔진 › Gemini에서 로그인해 주세요.";
  return null;
}

/** The setting and what each engine can do now (why not, when it cannot). */
export type DrawEngines = { setting: DrawEngineSetting; able: Record<DrawEngine, boolean>; why: Partial<Record<DrawEngine, string>> };

export function drawEngines(setting: DrawEngineSetting, codex: ProviderStatus | null | undefined, gemini: ProviderStatus | null | undefined): DrawEngines {
  const why: Partial<Record<DrawEngine, string>> = {};
  const codexWhy = codexDrawUnavailable(codex);
  const geminiWhy = geminiDrawUnavailable(gemini);
  if (codexWhy) why.codex = codexWhy;
  if (geminiWhy) why.gemini = geminiWhy;
  return { setting, able: { codex: !codexWhy, gemini: !geminiWhy }, why };
}

/** Who draws this conversation's pictures as things are now. */
export const resolveFor = (engines: DrawEngines, session: Pick<Session, "provider">): DrawEngineResolution => resolveDrawEngine(engines.setting, session.provider, engines.able);

/**
 * The engine named for a conversation (for the drawing tool and its instructions): the one that draws, or the named one
 * that cannot draw now (the tool then says so); null while the person is still to be asked, or when nobody can.
 */
export function drawerOf(engines: DrawEngines, session: Pick<Session, "provider">): DrawEngine | null {
  const resolved = resolveFor(engines, session);
  return "engine" in resolved ? resolved.engine : "unavailable" in resolved ? resolved.unavailable : null;
}
