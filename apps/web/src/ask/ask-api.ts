import type { Ask, AskAbout, AskKeptNote, AskList, AskView, ReviveNever, TalkTopic } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";

// The ask screens' calls into the gateway's 0.5.8 54b routes (apps/host/src/bots/ask-http.ts, ask-wire.ts). Nothing here
// decides anything: these are the person at this PC.

const id = (value: string) => encodeURIComponent(value);
const query = (about: AskAbout) => (about.kind === "run" ? `run=${id(about.runId)}` : about.kind === "case" ? `case=${id(about.caseId)}` : `expert=${id(about.expertId)}`);

export const askApi = (api: Api) => ({
  list: (about: AskAbout) => api.request<AskList>("GET", `/api/bots/asks?${query(about)}`).then((answer) => answer.asks),
  open: (about: AskAbout) => api.request<Ask>("POST", "/api/bots/asks", { about }),
  view: (askId: string) => api.request<AskView>("GET", `/api/bots/asks/${id(askId)}`),
  keep: (askId: string) => api.request<AskKeptNote>("POST", `/api/bots/asks/${id(askId)}/keep`, {}),
  /** 되살리기: 「옛 노트 하나 꺼내 보기」 (the person asks; always invited, not counted). */
  reviveLook: (expertId: string) => api.request<{ topic: TalkTopic | null; line: string }>("POST", `/api/experts/revive/experts/${id(expertId)}/look`, {}),
  /** 「이 노트는 꺼내지 않기」. */
  never: (topicId: string) => api.request<ReviveNever>("POST", `/api/experts/revive/topics/${id(topicId)}/never`, {}),
});

export const askMessage = (error: unknown, fallback: string) => (error instanceof ApiRequestError && error.message ? error.message : error instanceof Error && error.message ? error.message : fallback);
/** This gateway has no ask routes (an older one): the ask screens stay away. */
export const noAskRoute = (error: unknown) => error instanceof ApiRequestError && (error.status === 404 || error.status === 405 || error.status === 501) && !/^(ask_missing|run_missing|case_missing|expert_missing)/.test(error.code);
