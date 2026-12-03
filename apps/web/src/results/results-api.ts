import type { RunResults } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The results of a run over the gateway's routes (0.5.8 unit 53c: apps/host/src/bots/result-service.ts). Nothing here
// decides or records: the gateway makes the four facts by rule, records an opening from the document routes a tab uses,
// and binds 「이 결과로 넘긴다」 to the card it showed. The place is the route's, never sent from here.

const id = (value: string) => encodeURIComponent(value);

export const resultsApi = (api: Api) => ({
  run: (runId: string) => api.request<RunResults>("GET", `/api/bots/runs/${id(runId)}/results`),
  /** 「이 결과로 넘긴다」 — `revision` is the card's (a press on a changed card answers 409 「바뀌었습니다」). */
  handOver: (runId: string, path: string, revision: string) => api.request<RunResults>("POST", `/api/bots/runs/${id(runId)}/results/hand-over`, { path, revision }),
});
