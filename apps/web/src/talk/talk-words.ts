import { TALK_TOPIC_LABEL, type Session, type TalkKeptNote, type TalkTopic, type Work } from "@workbench/contracts";
import type { State } from "../state.ts";

// The words of the talk screens (0.5.8 52b). Plain and warm: an invitation, never a task — no counts of what is waiting,
// no "미처리", no "해야 할". Every line here says what a press does or what stays, and nothing nags (rules 9, 11, 14).

/** The expert's name as the screens show it: its place's title (the expert's record is not in the window's state). */
export function expertName(state: State, expertId: string): string {
  return Object.values(state.works).find((work) => work.expertHome?.expertId === expertId)?.title ?? "전문가";
}
export const expertWork = (state: State, expertId: string): Work | null => Object.values(state.works).find((work) => work.expertHome?.expertId === expertId) ?? null;

/** 「연구 전문가」가 이야깃거리를 가져왔습니다 · 반례: <title> */
export const invitationLine = (name: string, topic: Pick<TalkTopic, "kind" | "title">) => `「${name}」가 이야깃거리를 가져왔습니다 · ${TALK_TOPIC_LABEL[topic.kind]}: ${topic.title}`;

const monthDay = (at: number) => { const date = new Date(at); return `${date.getMonth() + 1}월 ${date.getDate()}일`; };
/** The line under an invitation: nothing is owed, it goes away by itself. */
export const lapseLine = (topic: Pick<TalkTopic, "lapseAt">) => `답하지 않아도 됩니다. 그대로 두면 ${monthDay(topic.lapseAt)}에 저절로 사라집니다.`;
/** 다음에: what happened (the topic is folded, nothing remains). */
export const LATER_SAID = "다음에 하기로 했습니다. 남은 일은 없습니다.";

/** A topic the screens still show: invited or quietly offered, and not past its time. Lapsed / set aside: simply gone. */
export const liveTopic = (topic: TalkTopic, now: number) => (topic.state === "invited" || topic.state === "offered") && topic.lapseAt > now;

export const evidenceWords = (topic: Pick<TalkTopic, "evidence">) => topic.evidence.map((entry) => entry.name).filter(Boolean);

export const TALK_READ_ONLY = "이 대화는 읽기만 합니다 — 파일을 고치거나 명령을 실행하지 않습니다.";
export const KEEP_HINT = "내가 친 문장만 「내 말」에 그대로 들어갑니다. 새 노트로 쓰고, 전에 남긴 노트는 덮어쓰지 않습니다.";
export const PROJECT_HINT = "크리에이터가 이 이야기를 읽고 계획을 먼저 보여 드립니다. 아직 아무것도 만들지 않습니다.";
export const THREAD_AI_HEADING = "## AI가 적은 줄";

/** Where a kept note went, in words. */
export const keptLine = (kept: Pick<TalkKeptNote, "path" | "where">) => `노트를 남겼습니다 — ${kept.where === "vault" ? "볼트의 받은편지함" : "전문가의 「이야기」 폴더"}: ${fileName(kept.path)}`;
export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** The 줄거리 split at the AI's part: the person's lines above, the lines the AI added below (visibly marked on screen). */
export function splitThread(text: string): { mine: string; ai: string | null } {
  const at = text.indexOf(THREAD_AI_HEADING);
  if (at < 0) return { mine: text, ai: null };
  const ai = text.slice(at + THREAD_AI_HEADING.length).replace(/<!--[\s\S]*?-->/g, "").trim();
  return { mine: text.slice(0, at).trimEnd(), ai };
}

/** 하루에 먼저 꺼내는 말 — one sentence of what happens over the number. */
export const SAID_FIRST_OVER = "이 수를 넘는 말은 PC에만 남고 메신저로는 보내지 않습니다. 팀이 내 결정을 기다린다는 알림은 여기에 들지 않습니다.";
export const SAID_FIRST_MAX = 20;

/** The session the screens open, once this window knows it (the gateway's answer can come before its event). */
export const knownSession = (state: State, sessionId: string): Session | null => state.sessions[sessionId] ?? null;
