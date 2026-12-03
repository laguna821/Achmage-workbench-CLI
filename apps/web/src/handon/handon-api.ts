import type { ExportPreview, ExportSaved, GapsPage, HandonView, ImportAccepted, ImportPreview, Received, RequestStarted, UserExpert, UserTeam } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The screens' calls into the gateway's 0.5.8 55b routes (apps/host/src/bots/bundle-wire.ts). Nothing here decides: the
// gateway builds the bundle from its allow-list, parses a received one strictly, and keeps the view the person chose.
// The view is a VIEW: every other route answers the same whichever view is shown.

const id = (value: string) => encodeURIComponent(value);

export const handonApi = (api: Api) => ({
  exportPreview: (subject: { kind: "team"; workId: string } | { kind: "expert"; expertId: string }) => api.request<ExportPreview>("POST", "/api/bots/handon/export", subject),
  exportSave: (token: string, path: string) => api.request<ExportSaved>("POST", `/api/bots/handon/export/${id(token)}/save`, { path }),
  exportBytes: (token: string) => api.bytes(`/api/bots/handon/export/${id(token)}/file`),
  importPreview: (base64: string) => api.request<ImportPreview>("POST", "/api/bots/handon/import", { data: base64 }),
  importAccept: (token: string) => api.request<ImportAccepted>("POST", `/api/bots/handon/import/${id(token)}/accept`, {}),
  received: () => api.request<{ received: Received[] }>("GET", "/api/bots/handon/received").then((answer) => answer.received),
  receivedMain: (receivedId: string) => api.request<{ title: string; text: string; sha256: string }>("GET", `/api/bots/handon/received/${id(receivedId)}/main`),
  setView: (subject: { kind: "team"; workId: string } | { kind: "expert"; expertId: string }, view: HandonView) => api.request<{ view: HandonView }>("POST", "/api/bots/handon/view", { ...subject, view }),
  team: (workId: string) => api.request<UserTeam>("GET", `/api/bots/handon/teams/${id(workId)}`),
  requestTeam: (workId: string, text: string) => api.request<RequestStarted>("POST", `/api/bots/handon/teams/${id(workId)}/request`, { text }),
  expert: (expertId: string) => api.request<UserExpert>("GET", `/api/bots/handon/experts/${id(expertId)}`),
  requestExpert: (expertId: string, text: string) => api.request<RequestStarted>("POST", `/api/bots/handon/experts/${id(expertId)}/request`, { text }),
  gaps: (workId: string) => api.request<GapsPage>("GET", `/api/bots/handon/gaps/${id(workId)}`),
  offerCandidate: (workId: string, key: string) => api.request<GapsPage>("POST", `/api/bots/handon/gaps/${id(workId)}/candidates`, { key }),
  saveGaps: (workId: string, path: string) => api.request<{ path: string; bytes: number }>("POST", `/api/bots/handon/gaps/${id(workId)}/save`, { path }),
});
export type HandonApi = ReturnType<typeof handonApi>;

/** The desktop app (not a browser, not a paired phone): files are written where its save dialog points. */
export const inDesktop = (api: Api) => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && !api.isRemote;

/** The desktop's save dialog (null when cancelled). */
export async function pickSave(title: string, defaultPath: string, filter: { name: string; extensions: string[] }): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ title, defaultPath, filters: [filter] });
}

/** A file the person picked, as base64 (bounded first: a file over the bound is never read). */
export async function fileBase64(file: File, limit: number): Promise<string> {
  if (file.size > limit) throw new Error(`파일이 너무 큽니다(${Math.round(limit / 1024 / 1024)} MB까지).`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Sizes in a person's words. */
export const sizeWords = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
