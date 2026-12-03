// The person's cards (0.5.8 unit 51a; plan ux/backlog-058.md § 4 rules 2, 4, 9, 10, 16, § 5 Z2 · A1 · B5, HC-01/06/15/17/22-24).
//
// A STOP is a place where a team, an expert, a case or a proposal waits for a person. 0.5.8 keeps a stop only where the
// person judges something, and says which judgement (`judgement`) and what the stop is there to prevent (`prevents`,
// rule 9). Everything else is a PASSAGE: the flow goes on, what passed is visible, it can be undone or stopped.
//
// One list for every surface: the PC home's 「지금」 for bots, the messenger's 「지금 판」 and the phone screen read
// `GET /api/bots/cards`; every decision goes through ONE function on the gateway (`POST /api/bots/cards/:id/decide`, or
// `decideFrom(place, …)` for the messenger adapters). A decision is bound to the card's `revision` — a hash of everything
// the card showed; a stale revision is refused with CARD_CHANGED. The place is written by the gateway from the route or
// adapter the call came through, never from a body. Cards are made by rule from state (no model); their text passes the
// credential scrubber. The fixed deny list is never a card and is answered nowhere.

import { AMEND_STOP_KINDS } from "./amend.ts";

/** Where a person decided: the PC window, a paired messenger (Telegram, Slack), a paired phone's screen. */
export type CardPlace = "pc" | "telegram" | "slack" | "phone";
export const CARD_PLACES: CardPlace[] = ["pc", "telegram", "slack", "phone"];
export const CARD_PLACE_LABEL: Record<CardPlace, string> = { pc: "PC", telegram: "텔레그램", slack: "Slack", phone: "휴대폰" };

/** The stop kinds that survive Z2 (each has a judgement). A card of any other kind is a gateway fault (HC-15). */
export type StopKind =
  | "hold" | "limit_budget" | "limit_repeat" | "question" | "needs_check" | "step_failed" | "run_end"
  | "plan_approval" | "case" | "memory" | "widen_suggestion" | "withdraw_suggestion"
  /** 0.5.8 53b: a member's draft of something that goes outside (초안은 AI, 보내는 것은 나). */
  | "outward"
  /** 0.5.8 55a (amend.ts): the amended plan's approval, the in-flight choice, the 「더 짧게」 suggestion. */
  | import("./amend.ts").AmendStopKind;

/** What goes on by itself but stays visible (rule 2): never counted as a stop, never in the attention number. */
export type PassageKind = "usage_wait" | "waiting_tool" | "waiting_external" | "answered_again" | "paused";

/** One choice as the registry fixes it: `widens` the person's grant, or acts `outward` (leaves the computer). */
export type StopChoiceDef = { id: string; label: string; widens: boolean; outward: boolean; /** The choice carries the person's own words. */ text?: boolean };

export type StopKindDef = {
  kind: StopKind;
  /** The card's name on every surface. */
  title: string;
  /** 「여기서 무엇을 판단하는가」 — one Korean sentence (required). */
  judgement: string;
  /** What the stop is there to prevent (rule 9; required): when that risk is gone, the stop can go. */
  prevents: string;
  /** The fixed choices (a member's question adds its own picks after `answer`). */
  choices: StopChoiceDef[];
  /** Raised by the system from the record (a suggestion; rule 14 counts these), not by a team waiting. */
  systemInitiated: boolean;
};

const c = (id: string, label: string, extra: Partial<StopChoiceDef> = {}): StopChoiceDef => ({ id, label, widens: false, outward: false, ...extra });

/** The registry: one entry per stop kind that survives (HC-15 fails when an entry lacks judgement or prevents). */
export const STOP_KINDS: Record<StopKind, StopKindDef> = {
  hold: { kind: "hold", title: "허락 범위 밖 요청", systemInitiated: false,
    judgement: "허락 범위 밖의 이 요청을 이번 한 번만 할지, 범위에 넣어 앞으로도 하게 할지, 막을지 정한다.",
    prevents: "승인하지 않은 일(파일 · 명령 · 주소 · 도구)을 팀원이 사람 모르게 하는 것",
    choices: [c("once", "이번만 허용"), c("add", "범위에 추가", { widens: true }), c("deny", "거절")] },
  limit_budget: { kind: "limit_budget", title: "허락 범위의 한도", systemInitiated: false,
    judgement: "승인한 한도(하루 요청 수 · 동시 실행 · 단계 수)를 넘겨 한 번 더 보낼지, 여기서 끝낼지 정한다.",
    prevents: "승인할 때 정한 양보다 많이 돌아 시간 · 사용량이 사람 모르게 쓰이는 것",
    choices: [c("continue", "이어서 하기"), c("end", "여기까지")] },
  limit_repeat: { kind: "limit_repeat", title: "같은 요청 반복", systemInitiated: false,
    judgement: "같은 일이 되풀이되는 것이 진전인지 고리인지 보고, 한 번 더 보낼지 끝낼지 정한다.",
    prevents: "팀원끼리 같은 일을 주고받으며 끝없이 도는 것",
    choices: [c("continue", "이어서 하기"), c("end", "여기까지")] },
  question: { kind: "question", title: "팀원의 질문", systemInitiated: false,
    judgement: "팀원이 혼자 정할 수 없어 물은 것(그 질문의 내용)을 사람이 정한다.",
    prevents: "사람이 정할 것을 팀원이 짐작으로 정하는 것",
    choices: [c("answer", "답하기", { text: true })] },
  needs_check: { kind: "needs_check", title: "결과 확인 필요", systemInitiated: false,
    judgement: "결과를 모르는 단계를 다시 보낼지(두 번 일어날 수 있다), 읽기만 하는 확인을 보낼지, 건너뛸지 정한다.",
    prevents: "결과를 모르는 요청이 저절로 다시 보내져 같은 일이 두 번 일어나는 것",
    choices: [c("check", "원본 확인 턴"), c("retry", "다시 실행"), c("skip", "건너뛰기")] },
  step_failed: { kind: "step_failed", title: "단계 실패", systemInitiated: false,
    judgement: "실패한 단계를 다시 맡길지, 건너뛰고 다음으로 갈지 정한다.",
    prevents: "실패한 단계가 저절로 되풀이되거나, 실패를 모른 채 다음 단계가 이어지는 것",
    choices: [c("retry", "다시 실행"), c("skip", "건너뛰기")] },
  run_end: { kind: "run_end", title: "끝낼지 정하기", systemInitiated: false,
    judgement: "단계는 다 끝났는데 완료 기준이 다 차지 않았다 — 이 결과로 일감을 끝낼지 정한다.",
    prevents: "완료 기준을 채우지 못한 결과가 끝난 일로 적히는 것",
    choices: [c("end", "여기서 끝내기")] },
  plan_approval: { kind: "plan_approval", title: "작전지도 승인", systemInitiated: false,
    judgement: "이 판의 목표 · 팀 · 단계 · 허락 범위로 일을 시작해도 되는지(팀 없이 끝나는 답이면 그 답을 이대로 받을지) 정한다.",
    prevents: "사람이 보지 않은 계획과 허락 범위로 팀이 만들어지고 일하거나, 보지 않은 답이 프로젝트 노트에 적히는 것",
    // 0.5.8 51g: `accept` 「이대로 받기」 — a no-team answer (없애기 · 도구 하나) taken, bound to the hash; it makes nothing.
    choices: [c("approve", "승인", { widens: true }), c("accept", "이대로 받기"), c("snooze", "나중에"), c("decline", "하지 않기")] },
  case: { kind: "case", title: "전문가가 찾은 사안", systemInitiated: false,
    judgement: "전문가가 찾은 이 일을 프로젝트로 키울지, 미룰지, 넘길지 정한다.",
    prevents: "전문가가 찾은 일이 사람 모르게 프로젝트가 되거나, 알리지 않고 묻히는 것",
    choices: [c("propose", "프로젝트로"), c("snooze", "나중에"), c("dismiss", "넘기기")] },
  memory: { kind: "memory", title: "기억 후보", systemInitiated: false,
    judgement: "AI가 일하며 배운 줄을 이 전문가의 기억으로 둘지 정한다(내 지식과 AI의 지식을 가른다).",
    prevents: "AI가 배운 것이 사람 모르게 전문가의 기억이 되어 다음 일에 쓰이는 것",
    choices: [c("take_all", "모두 반영"), c("drop_all", "모두 버림")] },
  widen_suggestion: { kind: "widen_suggestion", title: "범위에 넣을까요", systemInitiated: true,
    judgement: "늘 「이번만 허용」으로 답한 요청을 허락 범위에 넣어, 다음부터 묻지 않게 할지 정한다.",
    prevents: "기록만 보고 허락 범위가 저절로 넓어지는 것",
    choices: [c("add", "범위에 넣기", { widens: true }), c("keep", "그대로 두기")] },
  withdraw_suggestion: { kind: "withdraw_suggestion", title: "거둘까요", systemInitiated: true,
    judgement: "오래 쓰지 않은 허락 한 줄을 거둘지 정한다.",
    prevents: "쓰지 않는 허락이 남아 범위가 필요 이상으로 넓은 채 있는 것",
    choices: [c("withdraw", "거두기"), c("keep", "그대로 두기")] },
  // 0.5.8 53b (plan C4): none of these choices sends anything — Workbench sends no mail and posts nothing. 「내가 보낸다」
  // hands the draft to the person's own channel; 「보냈음」 / 「아직」 are the quiet follow-up once it was handed over.
  outward: { kind: "outward", title: "바깥으로 보낼 초안", systemInitiated: false,
    judgement: "이 내용이 이 사람에게 내 이름으로 나가도 되는지 정한다.",
    prevents: "읽지 않은 글이 내 이름으로 바깥에 나가는 것",
    // open: 내가 보낸다 · 고쳐서 다시 · 보내지 않기; handed over: 보냈음 · 아직 · 보내지 않기 (each phase's first is its key).
    choices: [c("send", "내가 보낸다"), c("rewrite", "고쳐서 다시", { text: true }), c("sent", "보냈음"), c("later", "아직"), c("decline", "보내지 않기")] },
  // 0.5.8 55a: the three kinds of the amend unit (packages/contracts/src/amend.ts), each with its judgement and prevents.
  ...AMEND_STOP_KINDS,
};

export const STOP_KIND_LIST = Object.keys(STOP_KINDS) as StopKind[];

/** What each passage is (its row on the screens) and what may be done on it (never required). */
export const PASSAGE_KINDS: Record<PassageKind, { title: string; why: string; actions: StopChoiceDef[] }> = {
  usage_wait: { title: "사용 한도로 기다림", why: "풀리는 시각에 저절로 이어 가므로 사람이 정할 것이 없다", actions: [c("now", "지금 보내기"), c("end", "여기까지")] },
  waiting_tool: { title: "도구 복구 대기", why: "도구를 다시 사용할 수 있을 때 같은 단계를 이어 갑니다", actions: [c("retry", "도구 다시 시도")] },
  waiting_external: { title: "회신 기다림", why: "바깥에서 올 것을 기다린다(날짜 · 열쇠 · 폴더로도 끝난다)", actions: [c("arrived", "회신 옴", { text: true })] },
  answered_again: { title: "앞서 한 답으로 이어 감", why: "사람이 이미 답한 것을 다시 묻지 않는다(규칙 10)", actions: [] },
  paused: { title: "멈춤", why: "사람이 멈췄다. 이어 가기 전에는 새 요청을 보내지 않는다", actions: [c("resume", "이어 가기")] },
};

/** What a card is about, by the names a person uses (ids only to find it again). */
export type CardSubject = {
  workId: string | null;
  /** The project's title. */
  work: string | null;
  runId?: string | null;
  /** The run's title (일감). */
  run?: string | null;
  stepId?: string | null;
  /** "2단계 「자료 점검」". */
  step?: string | null;
  /** The member's role name. */
  member?: string | null;
  expertId?: string | null;
  expert?: string | null;
  caseId?: string | null;
  case?: string | null;
  proposalId?: string | null;
  /** Approved or offered bytes used to build the displayed proposal card. */
  proposalHash?: string;
  proposal?: string | null;
  localAccessChoice?: boolean;
  grantId?: string | null;
};

/** One choice as a card offers it now, with what happens when it is chosen (rule 4). */
export type CardChoice = { id: string; label: string; effect: string; widens: boolean; outward: boolean; text?: boolean };

/** Everything the judgement rests on, never shortened (rule 16 ①): the messenger shows the same basis as the PC. */
export type CardBasis = {
  /** The request exactly as the engine asked it (a command line verbatim), when there is one. */
  request: { kind: string; text: string; cwd: string | null; tool: string | null } | null;
  /** The places it touches (paths, hosts, tools). */
  places: string[];
  /** Which rule held it, in words (and the rule's own name in brackets). */
  rule: string | null;
  /** The documents involved, by name and revision. */
  documents: { name: string; revision: string | number | null }[];
  /** Counts from the record. */
  counts: { label: string; value: number }[];
  /** The rest, in full: the question, the plan, the evidence, the records a suggestion rests on. */
  lines: string[];
};

export type CardDecided = { choiceId: string; place: CardPlace; at: number };

/** A card that waits for a person. */
export type PersonCard = {
  id: string;
  kind: StopKind;
  /** The first line, enough while driving: who waits for what, and what stays stopped. */
  headline: string;
  subject: CardSubject;
  /** sha256 over everything shown (kind, subject, headline, the four lines, basis, choices): a decision is bound to it. */
  revision: string;
  judgement: string;
  prevents: string;
  /** 끝난 것. */
  done: string;
  /** 지금 멈춘 것. */
  stopped: string;
  /** 그만두면 지켜지는 것. */
  kept: string;
  basis: CardBasis;
  /** Each with its 고르면 일어날 일. */
  choices: CardChoice[];
  systemInitiated: boolean;
  createdAt: number;
  decided?: CardDecided | null;
  /**
   * 0.5.8 53b (outward cards only): the draft's attachments the messenger sends as files with the card, and — once the
   * person chose 「내가 보낸다」 — what the PC's keys hand over (a mailto link, the body to copy). Absent on other kinds.
   */
  outward?: { draftId: string; revision: number; phase: "open" | "handed";
    /** The gateway's copies (empty while open: nothing of a file's content leaves before 「내가 보낸다」, review F1). */
    files: { name: string; path: string; sha256?: string; warning?: string | null; secret?: boolean }[];
    mailto: string | null; body: string; head: string } | null;
};

/** A passage row: visible, reversible, never required. Its actions go through the same decide function. */
export type CardPassage = {
  id: string;
  kind: PassageKind;
  subject: CardSubject;
  revision: string;
  line: string;
  since: number;
  actions: CardChoice[];
};

/** `GET /api/bots/cards`: the open cards and the passages, made now from state. */
export type CardsList = {
  cards: PersonCard[]; passages: CardPassage[]; at: number;
  /**
   * 0.5.8 51b (optional): the person's decisions of the last day, newest first — so a card decided in one place (the
   * messenger, another screen) settles where it is still shown, saying what, where and when.
   */
  decided?: CardDecision[];
};

/** `POST /api/bots/cards/:id/decide` body (the place is NOT in it: the gateway writes it from the route). */
export type CardDecideInput = { choiceId: string; revision: string; text?: string; localAccess?: boolean };

/** What deciding answered. `again`: the same revision was decided before — this is that one result. */
export type CardDecision = { cardId: string; revision: string; choiceId: string; place: CardPlace; at: number; again: boolean; line: string };

/** The 409 line of a stale revision (and of a card that is no longer open). */
export const CARD_CHANGED = "바뀌었습니다. 다시 확인해 주세요.";

/** How long the record suggestion looks back: the same request answered 「이번만 허용」 this many times in a row. */
export const WIDEN_AFTER = 5;
/** A grant line not used for this long is offered for withdrawal. */
export const WITHDRAW_AFTER_DAYS = 30;

/** The routes (apps/host/src/bots/card-http.ts). */
export const CARD_ROUTES = {
  list: "GET /api/bots/cards",
  decide: "POST /api/bots/cards/:id/decide",
  pause: "POST /api/bots/runs/:id/pause",
  resume: "POST /api/bots/runs/:id/resume",
} as const;

/** The one line of what stays while a run is paused ("멈춘 동안: 끝난 단계 3개와 그 결과는 그대로입니다"). */
export const pauseLine = (finished: number, running: string | null) =>
  `멈춘 동안: 끝난 단계 ${finished}개와 그 결과는 그대로입니다.${running ? ` 지금 일하는 ${running}는 이번 턴만 마치고, 그 결과는 이어 가기 전까지 넘기지 않습니다.` : ""} 새 요청은 보내지 않습니다.`;
