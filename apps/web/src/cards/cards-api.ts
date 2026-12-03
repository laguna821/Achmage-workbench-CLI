import type { CardDecideInput, CardDecision, CardsList, RunView } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The person's cards over the gateway's ONE list and ONE decide (0.5.8 unit 51a: apps/host/src/bots/card-http.ts).
// Nothing here decides anything; the place ("pc") is written by the gateway from the route, never sent from here.

const id = (value: string) => encodeURIComponent(value);

export const cardsApi = (api: Api) => ({
  list: () => api.request<CardsList>("GET", "/api/bots/cards"),
  /** Bound to the revision shown: a stale one answers 409 「바뀌었습니다. 다시 확인해 주세요.」. */
  decide: (cardId: string, input: CardDecideInput) => api.request<CardDecision>("POST", `/api/bots/cards/${id(cardId)}/decide`, input),
  pause: (runId: string) => api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/pause`, {}),
  resume: (runId: string) => api.request<RunView>("POST", `/api/bots/runs/${id(runId)}/resume`, {}),
});
