import { LEDGER_ROUTES, type OutsideInput, type PersonLedger, type WorkLedger } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The person's ledger over the gateway's routes (0.5.8 unit 51e: apps/host/src/bots/ledger-http.ts). Nothing here counts:
// the gateway does, by rule, and writes the same line into the project note. The place of the outside answer is written
// by the gateway from the route ("pc"), never sent from here.

const id = (value: string) => encodeURIComponent(value);
const at = (route: string, value: string) => route.replace(":id", id(value));

export const ledgerApi = (api: Api) => ({
  run: (runId: string) => api.request<PersonLedger>("GET", at(LEDGER_ROUTES.run, runId)),
  work: (workId: string) => api.request<WorkLedger>("GET", at(LEDGER_ROUTES.work, workId)),
  /** Once per ended run; a second answer is refused (409). */
  answerOutside: (runId: string, input: OutsideInput) => api.request<PersonLedger>("POST", at(LEDGER_ROUTES.outside, runId), input),
});
