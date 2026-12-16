import type { UiPrefs } from "@workbench/contracts";

// 0.6.4: 전체 접근 became the default access for every engine. The gateway moves an older profile once
// (apps/host/src/access-default.ts) and leaves `accessNotice` in the screen preferences; the top bar says it
// until the person acknowledges it.

export const ACCESS_DEFAULT_NOTICE = "0.6.4부터 새 대화는 묻지 않고 진행하는 「전체 접근」으로 시작합니다. 「묻기」로 골라 두신 엔진은 그대로입니다. 설정 › AI 엔진에서 바꿀 수 있습니다.";

export const showsAccessNotice = (prefs: UiPrefs | null | undefined) => prefs?.accessNotice === "0.6.4";
