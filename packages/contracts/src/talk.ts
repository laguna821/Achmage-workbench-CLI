import type { RequestActor } from "./actors.ts";
import type { Provider } from "./index.ts";

// 0.5.8 unit 52a (plan § 5 D1 · D2 · D4 · D5, rules 11 · 12 · 14, § 5.10 커피챗): the expert as someone to think with.
//
//   이야깃거리 (TalkTopic)  — an expert's second output: a short thing worth talking about, offered by an engine through
//                             `workbench-bot talk offer` (or made by rule after practice). The gateway decides by rule
//                             whether to invite the person. It is never a duty: an invitation not answered lapses and
//                             is not counted anywhere.
//   커피챗 (Talk)           — a conversation at the expert's place marked `talk`, read-only, with the dialogue
//                             instructions and the 줄거리 file ("우리가 어디까지 이야기했나") as material.
//   먼저 꺼낸 말 (said first) — ONE daily number the person sets for everything the system says first on a messenger.

// ── 이야깃거리 ─────────────────────────────────────────────────────────────────────────────────────

/** 뜻밖의 연결 / 반례 / 옛 노트 / 이제 가능해진 것 / 해 본 뒤. */
export type TalkTopicKind = "link" | "counter" | "old_note" | "now_possible" | "after_practice";
export const TALK_TOPIC_KINDS: TalkTopicKind[] = ["link", "counter", "old_note", "now_possible", "after_practice"];
export const TALK_TOPIC_LABEL: Record<TalkTopicKind, string> = {
  link: "뜻밖의 연결", counter: "반례", old_note: "옛 노트", now_possible: "이제 가능해진 것", after_practice: "해 본 뒤",
};

/**
 * offered → invited → taken (a talk is open) | lapsed (not answered in time) | set_aside (the person's 다음에).
 * `offered` = kept quietly on the expert's page (not invited: the frequency or one open invitation already).
 * Lapsed and set-aside topics are not unfinished work: nothing counts them, nothing sends them again.
 */
export type TalkTopicState = "offered" | "invited" | "taken" | "lapsed" | "set_aside";

/** A piece of evidence by name (a document, a note, a file, a page, a project); `ref` what it points at, when known. */
export type TalkEvidence = { name: string; ref: string | null };

/** Where a topic came from: an engine of the expert (its conversation), the gateway's rule (해 본 뒤), the person asking ("지금 이야깃거리 하나"). */
export type TalkTopicOrigin = "engine" | "rule" | "asked";

export type TalkTopic = {
  id: string;
  expertId: string;
  kind: TalkTopicKind;
  /** One line. */
  title: string;
  /** Two or three sentences. */
  body: string;
  evidence: TalkEvidence[];
  state: TalkTopicState;
  origin: TalkTopicOrigin;
  /** The conversation it was offered in (an engine's), or null (by rule). */
  sessionId: string | null;
  /** 해 본 뒤: the team run it follows. */
  runId: string | null;
  /** Invited: where it was said — the PC home list always; the messengers only when the attention number admitted it. */
  invitedAt: number | null;
  messenger: boolean;
  /** When an offered / invited topic lapses (offered or invited time + the lapse time). */
  lapseAt: number;
  takenAt: number | null;
  talkId: string | null;
  closedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** (0.5.8 54b, 되살리기) An `old_note` topic made by rule from the vault: the note, the quoted lines, why now. */
  note?: import("./ask.ts").RevivedNote | null;
};

/** How often an expert speaks first (the person's setting per expert): 부를 때만 / 주 1회 / 주 3회 / 매일 짧게. */
export type TalkFrequency = "on_call" | "weekly" | "thrice_weekly" | "daily_short";
export const TALK_FREQUENCIES: TalkFrequency[] = ["on_call", "weekly", "thrice_weekly", "daily_short"];
export const TALK_FREQUENCY_LABEL: Record<TalkFrequency, string> = { on_call: "부를 때만", weekly: "주 1회", thrice_weekly: "주 3회", daily_short: "매일 짧게" };

export type ExpertTalkSettings = {
  expertId: string;
  frequency: TalkFrequency;
  /** The last time the gateway asked this expert to look for a topic by its frequency (null: never). */
  lastLookAt: number | null;
  /** The expert's conversation where the gateway asks for topics (made when first needed). */
  lookSessionId?: string | null;
  /** The person asked "지금 이야깃거리 하나" at this time and no topic has come yet. */
  askedAt?: number | null;
};

// ── 커피챗 ─────────────────────────────────────────────────────────────────────────────────────────

export type TalkState = "open" | "closed";

export type Talk = {
  id: string;
  expertId: string;
  /** The topic it was opened from (null: the person started it — "커피챗"). */
  topicId: string | null;
  /** What it is about, one line (the topic's title, or what the person gave). */
  subject: string;
  /** The conversation at the expert's place (marked `Session.expert.talkId`). */
  sessionId: string;
  provider: Provider;
  state: TalkState;
  /** Where it was opened: this PC, or a paired messenger chat (then the talk continues in that chat). */
  openedVia: "pc" | "messenger";
  bindingId: string | null;
  /** The 줄거리 file's name inside the expert's `이야기/` folder. */
  threadFile: string;
  /** The AI's offered summary for 내 말 남기기 (`workbench-bot talk summary`), or null. */
  summary: string | null;
  /** Notes kept from this talk (absolute paths). */
  kept: string[];
  /** 해 보자: the proposal the creator writes from this talk. */
  proposalId: string | null;
  /** 해 보자: the creator's conversation. */
  creatorSessionId?: string | null;
  createdAt: number;
  updatedAt: number;
};

/** The 줄거리 file as the screens read and write it (revision-checked like the role note). */
export type TalkThread = { text: string; revision: number; path: string };

/** An eligible person-authored item in this talk, identified by its immutable transcript id. */
export type TalkUtterance = { id: string; text: string };
/** 내 말 남기기: what was written and where. */
export type TalkKeptNote = { path: string; where: "vault" | "expert"; mine: number; summary: boolean };

/** 해 보자: the creator started with the talk as material. */
export type TalkProjectStart = { proposalId: string; sessionId: string; sent: boolean; problem: string | null; again: boolean };

// ── 먼저 꺼낸 말 (rule 14) ──────────────────────────────────────────────────────────────────────────

/**
 * What the system says first on a messenger. `waiting_decision` (a team waits for the person's decision) is exempt:
 * always admitted, never counted, never dropped.
 */
export type SaidFirstKind = "case_notice" | "offer" | "talk_invitation" | "suggestion" | "weekly_page" | "waiting_decision";
export const SAID_FIRST_KINDS: SaidFirstKind[] = ["case_notice", "offer", "talk_invitation", "suggestion", "weekly_page", "waiting_decision"];
export const SAID_FIRST_LABEL: Record<SaidFirstKind, string> = {
  case_notice: "사안 알림", offer: "제안", talk_invitation: "이야깃거리", suggestion: "제안 카드", weekly_page: "주간 한 장", waiting_decision: "결정을 기다리는 알림",
};

/** Today's count: "오늘 먼저 꺼낸 말 2 / 3". */
export type SaidFirstToday = {
  /** The person's number (default 3; 0 = nothing first). */
  daily: number;
  said: number;
  /** The day counted (the PC's local date, YYYY-MM-DD). */
  day: string;
  /** Said today by kind (admitted ones only). */
  byKind: Partial<Record<SaidFirstKind, number>>;
  /** Kept on the PC only today because the number was reached. */
  heldBack: number;
  /** "오늘 먼저 꺼낸 말 2 / 3". */
  line: string;
};

/** What the screens read for one expert's talks. */
export type ExpertTalkView = { settings: ExpertTalkSettings; topics: TalkTopic[]; talks: Talk[] };

/** A talk's request author as the gateway recorded it (never from a body). */
export type TalkActor = RequestActor | null;
