// The phone screen (Tailscale) gets the teams, the cards and the person's hands (0.5.8 unit 54c; plan ux/backlog-058.md
// § 5.10 M5, rules 2 · 4 · 16; HC-22, 23, 26 on the phone place).
//
// THE list of /api/bots, /api/grants and /api/experts routes a PAIRED device may reach that it could not reach in 0.5.7.
// The device gateway admits a route of these families only through this list (devices/scope.ts `phoneRoute`), and the
// gateway's own bots routes let a device request through only when it is on this list (bots/http.ts). A test pins the
// list (devices/phone-routes.test.ts): a route added here fails it until the test names it too.
//
// The place is written by the gateway from the device channel ("phone"), never read from a body.

import type { DevicePermission } from "./devices.ts";
import { messengerAction, type MessengerCommand } from "./mobile.ts";

/**
 * What a route does, for the permission it needs:
 *  - "read": shows something (the device's "대화·파일 읽기").
 *  - "choice": a card's decision; what it needs follows the choice (messengerAction: a choice that refuses, keeps,
 *    narrows or puts off is "stop", every other is "decide").
 *  - "halt": 멈춤 (stopping is the device's "작업 취소", or 전부).
 *  - "decide": acts — approves, widens, sends, starts or writes (the device's "AI 요청 승인").
 */
export type PhoneRouteAction = "read" | "choice" | "halt" | "decide";
/**
 * Whose project the route is about (the gateway resolves it; a project the device does not hold is refused):
 * "card" (the card's subject), "run", "workQuery" (?workId=, required), "workParam" (the path's :workId),
 * "proposal", "expert". What belongs to no single project (an expert's role note, an expert's case or memory card, a plan
 * for a new project or a new expert) is admitted only to a device holding EVERY project of the PC (review F3 / F4).
 */
export type PhoneRouteScope = "card" | "run" | "workQuery" | "workParam" | "proposal" | "expert";
export type PhoneRoute = { method: "GET" | "POST" | "PUT"; path: string; action: PhoneRouteAction; scope: PhoneRouteScope; why: string };

export const PHONE_ROUTES: readonly PhoneRoute[] = [
  // 1 · 지금 on the phone: the same list as the PC's (cut to the device's projects; an expert's cards have no project).
  { method: "GET", path: "/api/bots/cards", action: "read", scope: "card", why: "지금: 카드와 저절로 가는 것 (PC와 같은 목록, 이 기기의 프로젝트만)" },
  { method: "POST", path: "/api/bots/cards/:cardId/decide", action: "choice", scope: "card", why: "카드를 정하기 (보여 준 판에 묶임, 자리는 휴대폰)" },
  // 2 · teams and runs.
  { method: "GET", path: "/api/bots/teams", action: "read", scope: "workQuery", why: "프로젝트 팀 (팀원과 상태)" },
  { method: "GET", path: "/api/bots/runs", action: "read", scope: "workQuery", why: "프로젝트의 일감 목록 (마지막 일감을 찾음)" },
  { method: "GET", path: "/api/bots/runs/:runId", action: "read", scope: "run", why: "일감 카드: 단계, 상태, 손댈 수 있는 것" },
  { method: "GET", path: "/api/bots/runs/:runId/results", action: "read", scope: "run", why: "결과와 네 가지 사실" },
  { method: "GET", path: "/api/bots/journal/:workId", action: "read", scope: "workParam", why: "업무일지" },
  { method: "GET", path: "/api/bots/proposals", action: "read", scope: "workQuery", why: "프로젝트의 작전지도 목록" },
  { method: "GET", path: "/api/bots/proposals/:proposalId", action: "read", scope: "proposal", why: "작전지도 읽기 (승인은 그 카드로)" },
  { method: "POST", path: "/api/bots/proposals/:proposalId/answers", action: "decide", scope: "proposal", why: "보고 있는 작전지도의 질문에 답하기" },
  { method: "GET", path: "/api/grants", action: "read", scope: "workQuery", why: "팀의 허락 범위 읽기 (바꾸기는 PC)" },
  { method: "POST", path: "/api/bots/runs/:runId/pause", action: "halt", scope: "run", why: "멈춤" },
  { method: "POST", path: "/api/bots/runs/:runId/resume", action: "decide", scope: "run", why: "이어 가기 (다시 보내기 시작)" },
  { method: "POST", path: "/api/bots/runs/:runId/results/hand-over", action: "decide", scope: "run", why: "이 결과로 넘긴다 (보여 준 판에 묶임)" },
  // 3 · the person's hands.
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/take-over", action: "decide", scope: "run", why: "이 단계는 내가" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/hand-in", action: "decide", scope: "run", why: "결과 넣기 (글, 또는 휴대폰에서 불러온 프로젝트 안의 파일)" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/give-back", action: "decide", scope: "run", why: "팀원에게 다시 맡기기" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/again", action: "decide", scope: "run", why: "이 단계 다시 (한 문장)" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/restore", action: "decide", scope: "run", why: "이전 결과로 되돌리기" },
  { method: "GET", path: "/api/bots/runs/:runId/steps/:stepId/handover", action: "decide", scope: "run", why: "인계 문서 고치기를 열기 (넘긴 판을 문서로 적어 둠)" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/handover-text", action: "decide", scope: "run", why: "고친 판을 넘기기 (고친 글 전체, 본 판 필수, 모든 확인 뒤에 씀)" },
  { method: "POST", path: "/api/bots/runs/:runId/steps/:stepId/handover-choice", action: "decide", scope: "run", why: "고친 판으로 이 단계 다시 / 그대로 두기" },
  // 4 · role notes.
  { method: "PUT", path: "/api/experts/:expertId/role", action: "decide", scope: "expert", why: "역할 노트 고치기 (본 판에 묶임; 모든 프로젝트를 허용한 기기만)" },
  // 5 · 0.5.8 55a (amend.ts): 남은 계획 고치기 from the phone, what an amended plan changes, 도구가 바뀌면 다시 묻기.
  { method: "GET", path: "/api/bots/amend/proposals/:proposalId", action: "read", scope: "proposal", why: "고친 계획이 바꾸는 것과 허락 범위의 차이 읽기 (승인은 그 카드로)" },
  { method: "POST", path: "/api/bots/runs/:runId/amend", action: "decide", scope: "run", why: "남은 계획 고치기: 한 줄로 크리에이터를 다시 부름 (승인 전에는 아무것도 바뀌지 않음)" },
  { method: "POST", path: "/api/bots/amend/works/:workId/tools/open", action: "read", scope: "workParam", why: "도구가 바뀐 뒤 처음 열 때 한 번 보이는 목록" },
  { method: "POST", path: "/api/bots/amend/works/:workId/tools", action: "decide", scope: "workParam", why: "그대로 둔다 / 다시 살핀다 (크리에이터를 다시 부름)" },
  // 6 · 0.6.4 E3: 커피챗 from the phone screen — start, take, keep, 해 보자 (a talk lives at the expert's own place, outside
  // every project: only a device holding every project, as the role note). The 줄거리's edit, the frequency, the template and
  // the attention number stay the PC's (settings, not decisions).
  { method: "GET", path: "/api/experts/talk/topics", action: "read", scope: "expert", why: "기다리는 이야깃거리 (모든 프로젝트를 허용한 기기만)" },
  { method: "POST", path: "/api/experts/talk/topics/:topicId/take", action: "decide", scope: "expert", why: "이야기하기 (커피챗을 엶)" },
  // 다음에 refuses (like a card's 나중에): what stopping needs — 「작업 취소」 or 「AI 요청 승인」.
  { method: "POST", path: "/api/experts/talk/topics/:topicId/set-aside", action: "halt", scope: "expert", why: "다음에 (이야깃거리를 접음)" },
  { method: "GET", path: "/api/experts/talk/talks/:talkId", action: "read", scope: "expert", why: "커피챗 읽기" },
  { method: "GET", path: "/api/experts/talk/talks/:talkId/thread", action: "read", scope: "expert", why: "커피챗의 줄거리 읽기 (고치기는 PC)" },
  { method: "POST", path: "/api/experts/talk/talks/:talkId/keep", action: "decide", scope: "expert", why: "내 말 남기기 (내가 친 문장만 새 노트로)" },
  { method: "POST", path: "/api/experts/talk/talks/:talkId/project", action: "decide", scope: "expert", why: "해 보자 (크리에이터가 계획을 씀; 만들기는 그 카드로)" },
  { method: "GET", path: "/api/experts/:expertId/talk", action: "read", scope: "expert", why: "전문가의 커피챗 칸 (이야깃거리, 지난 커피챗)" },
  { method: "GET", path: "/api/experts/:expertId/talks", action: "read", scope: "expert", why: "전문가의 커피챗 목록" },
  { method: "POST", path: "/api/experts/:expertId/talks", action: "decide", scope: "expert", why: "커피챗 시작" },
];

/** The route of the list a request is (path without its query), with its named parts; null when it is none of them. */
export function matchPhoneRoute(method: string, pathname: string): { route: PhoneRoute; params: Record<string, string> } | null {
  const parts = pathname.split("/");
  for (const route of PHONE_ROUTES) {
    if (route.method !== method) continue;
    const pattern = route.path.split("/");
    if (pattern.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let index = 0; index < pattern.length && ok; index += 1) {
      const want = pattern[index]!, have = parts[index]!;
      if (want.startsWith(":")) {
        let value: string;
        try { value = decodeURIComponent(have); } catch { ok = false; break; }
        if (!value || value.includes("/")) ok = false; else params[want.slice(1)] = value;
      } else if (want !== have) ok = false;
    }
    if (ok) return { route, params };
  }
  return null;
}

/**
 * The messengers' command level, read from what the person allowed the device when pairing it (one concept, not a
 * second switch): 「AI 요청 승인」 → 전부; 「작업 취소」 without it → 읽기와 세우기만; neither → 읽기만 (off: nothing is decided).
 */
export function deviceCommand(permissions: readonly DevicePermission[]): MessengerCommand {
  if (permissions.includes("approve")) return "all";
  if (permissions.includes("cancel")) return "read_stop";
  return "off";
}
export const DEVICE_COMMAND_LABEL: Record<MessengerCommand, string> = { all: "전부", read_stop: "읽기와 세우기만", off: "읽기만" };
/** One line beside a paired device (설정 › 휴대폰과 다른 기기): where its level comes from. */
export const DEVICE_COMMAND_LINE: Record<MessengerCommand, string> = {
  all: "휴대폰 화면의 지휘: 전부 — 「AI 요청 승인」을 허용해서 카드의 모든 선택, 손대기, 인계 문서와 역할 노트 고치기를 휴대폰에서도 합니다(언제나 거절하는 목록은 어디서도 풀리지 않습니다).",
  read_stop: "휴대폰 화면의 지휘: 읽기와 세우기만 — 「작업 취소」만 허용해서 거절 · 여기까지 · 보류 · 멈춤만 휴대폰에서 정합니다. 승인 · 넓히기 · 보내기 · 손대기는 PC에서 합니다.",
  off: "휴대폰 화면의 지휘: 읽기만 — 카드와 팀을 보기만 합니다. 정하려면 이 기기를 다시 승인하며 「AI 요청 승인」이나 「작업 취소」를 허용하세요.",
};

/**
 * The device permission a route needs (null: none suffices — refused). `choiceId` only for "choice" routes. Stopping
 * (멈춤, a refusing choice) is allowed by 「작업 취소」 or 「AI 요청 승인」; everything that acts needs 「AI 요청 승인」.
 */
export function phonePermission(action: PhoneRouteAction, permissions: readonly DevicePermission[], choiceId?: string | null): DevicePermission | null {
  if (action === "read") return "read";
  const kind = action === "halt" ? "halt" : action === "decide" ? "decide" : messengerAction("card", choiceId ?? "") === "stop" ? "stop" : "decide";
  if (kind === "decide") return permissions.includes("approve") ? "approve" : null;
  return permissions.includes("approve") ? "approve" : permissions.includes("cancel") ? "cancel" : null;
}

/** 「화면에서 열기」: the address of one card on the phone screen (the page reads `#card=` after it connects). */
export const CARD_LINK_KEY = "card";
export function cardScreenUrl(base: string, cardId: string): string {
  const url = new URL(base);
  url.hash = `${CARD_LINK_KEY}=${encodeURIComponent(cardId)}`;
  return url.href;
}
export const SCREEN_LINK_LABEL = "화면에서 열기";

/** Words of the phone screen. */
export const PHONE_WORDS = {
  decidedHere: "휴대폰에서 정함",
  /** A device whose level does not allow a choice (said where the choice would be). */
  notAtThisLevel: "이 휴대폰에는 이 선택을 허용하지 않았습니다. PC에서 정해 주세요.",
  handoverEditorTitle: "인계 문서 고치기",
  handoverSend: "고친 판을 넘기기",
  shareFiles: "첨부와 함께 공유",
  mailOpen: "메일 앱에서 열기",
  bodyCopy: "본문 복사",
} as const;
