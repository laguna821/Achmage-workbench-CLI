import type { ExpertTalkSettings, ExpertTalkView, SaidFirstToday, Talk, TalkFrequency, TalkKeptNote, TalkProjectStart, TalkThread, TalkTopic, TalkUtterance } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";

// The talk screens' calls into the gateway's 0.5.8 routes (apps/host/src/bots/talk-http.ts). Nothing here decides
// anything: the routes are the person's at this PC. A paired phone may read; these screens hide writes there.

const id = (value: string) => encodeURIComponent(value);

export const talkApi = (api: Api) => ({
  /** 지금: the invitations (every expert), nothing else. */
  invitations: () => api.request<{ topics: TalkTopic[] }>("GET", "/api/experts/talk/topics?states=invited").then((answer) => answer.topics),
  take: (topicId: string) => api.request<{ topic: TalkTopic; talk: Talk; opened: boolean }>("POST", `/api/experts/talk/topics/${id(topicId)}/take`, {}),
  setAside: (topicId: string) => api.request<TalkTopic>("POST", `/api/experts/talk/topics/${id(topicId)}/set-aside`, {}),
  attention: () => api.request<SaidFirstToday>("GET", "/api/experts/talk/attention"),
  setAttention: (daily: number) => api.request<SaidFirstToday>("PUT", "/api/experts/talk/attention", { daily }),
  talk: (talkId: string) => api.request<Talk>("GET", `/api/experts/talk/talks/${id(talkId)}`),
  thread: (talkId: string) => api.request<TalkThread>("GET", `/api/experts/talk/talks/${id(talkId)}/thread`),
  writeThread: (talkId: string, text: string, expectedRevision: number) => api.request<TalkThread>("PUT", `/api/experts/talk/talks/${id(talkId)}/thread`, { text, expectedRevision }),
  mine: (talkId: string) => api.request<TalkUtterance[]>("GET", `/api/experts/talk/talks/${id(talkId)}/mine`),
  keep: (talkId: string, itemIds?: string[]) => api.request<TalkKeptNote>("POST", `/api/experts/talk/talks/${id(talkId)}/keep`, itemIds ? { itemIds } : {}),
  project: (talkId: string) => api.request<TalkProjectStart>("POST", `/api/experts/talk/talks/${id(talkId)}/project`, {}),
  view: (expertId: string) => api.request<ExpertTalkView>("GET", `/api/experts/${id(expertId)}/talk`),
  setFrequency: (expertId: string, frequency: TalkFrequency) => api.request<ExpertTalkSettings>("PUT", `/api/experts/${id(expertId)}/talk/frequency`, { frequency }),
  topicNow: (expertId: string) => api.request<{ sessionId: string }>("POST", `/api/experts/${id(expertId)}/talk/topic-now`, {}),
  coffee: (expertId: string, subject?: string) => api.request<Talk>("POST", `/api/experts/${id(expertId)}/talks`, subject ? { subject } : {}),
});

export type TalkApi = ReturnType<typeof talkApi>;

export const codeOf = (error: unknown) => (error instanceof ApiRequestError ? error.code : null);
export const messageOf = (error: unknown, fallback: string) => (error instanceof ApiRequestError && error.message ? error.message : error instanceof Error && error.message ? error.message : fallback);
/** This gateway has no talk routes (an older one): the talk screens stay away. */
export const noRoute = (error: unknown) => error instanceof ApiRequestError && (error.status === 404 || error.status === 405 || error.status === 501) && !/^(topic_missing|talk_missing|expert_missing)/.test(error.code);
