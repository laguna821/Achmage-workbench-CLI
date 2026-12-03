import { SHEET_ROUTES, type SheetMade, type WeeklyAnswer, type WeeklyFormat, type WeeklyPage, type WeeklySettings, type WeeklyTemplate, type WeeklyView } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The pages made by rule over the gateway's routes (0.5.8 unit 55c: apps/host/src/bots/sheet-http.ts). Nothing is made
// here: the gateway writes each page from its records and saves it as a document of the project.

const at = (route: string, value: string) => route.replace(":id", encodeURIComponent(value));

export const sheetsApi = (api: Api) => ({
  runHandover: (runId: string) => api.request<SheetMade>("POST", at(SHEET_ROUTES.runHandover, runId)),
  workHandover: (workId: string) => api.request<SheetMade>("POST", at(SHEET_ROUTES.workHandover, workId)),
  runShowcase: (runId: string) => api.request<SheetMade>("POST", at(SHEET_ROUTES.runShowcase, runId)),
  workShowcase: (workId: string, plan?: string) => api.request<SheetMade>("POST", `${at(SHEET_ROUTES.workShowcase, workId)}${plan ? `?plan=${encodeURIComponent(plan)}` : ""}`),
  weekly: () => api.request<WeeklyView>("GET", SHEET_ROUTES.weekly),
  live: () => api.request<WeeklyPage[]>("GET", SHEET_ROUTES.weeklyLive),
  setWeekly: (input: Partial<Pick<WeeklySettings, "on" | "day" | "hour">>) => api.request<WeeklyView>("PUT", SHEET_ROUTES.weeklySettings, input),
  template: () => api.request<WeeklyTemplate>("GET", SHEET_ROUTES.weeklyTemplate),
  setTemplate: (text: string, format: WeeklyFormat) => api.request<WeeklyTemplate>("PUT", SHEET_ROUTES.weeklyTemplate, { text, format }),
  selectTemplate: (format: WeeklyFormat) => api.request<WeeklyTemplate>("PUT", SHEET_ROUTES.weeklyTemplate, { format }),
  archived: (id: string) => api.request<WeeklyPage>("GET", `${SHEET_ROUTES.weekly}/archive/${encodeURIComponent(id)}`),
  open: (id: string) => api.request<WeeklyPage>("POST", at(SHEET_ROUTES.weeklyOpen, id)),
  keep: (id: string, answers?: WeeklyAnswer[]) => api.request<WeeklyPage>("POST", at(SHEET_ROUTES.weeklyKeep, id), answers?.length ? { answers } : undefined),
});
