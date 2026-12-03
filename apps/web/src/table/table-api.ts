import type { TableActRequest, TableKept, TableOpenRequest, TableRoom, TableSummary, TableView } from "@workbench/contracts";
import type { Api } from "../api.ts";

// The 원탁 page's calls into the gateway's 0.5.8 54a routes (apps/host/src/bots/table-http.ts). The routes are the
// person's at this PC: nothing here says who acts or where (the gateway writes that from the route).

const id = (value: string) => encodeURIComponent(value);

export const tableApi = (api: Api) => ({
  rooms: (expertId?: string) => api.request<{ rooms: TableSummary[] }>("GET", `/api/experts/table/rooms${expertId ? `?expertId=${id(expertId)}` : ""}`).then((answer) => answer.rooms),
  open: (request: TableOpenRequest) => api.request<TableView>("POST", "/api/experts/table/rooms", request),
  view: (roomId: string) => api.request<TableView>("GET", `/api/experts/table/rooms/${id(roomId)}`),
  act: (roomId: string, request: TableActRequest) => api.request<TableView>("POST", `/api/experts/table/rooms/${id(roomId)}/act`, request),
  conclude: (roomId: string, text: string) => api.request<TableRoom>("PUT", `/api/experts/table/rooms/${id(roomId)}/conclusion`, { text }),
  keep: (roomId: string) => api.request<TableKept>("POST", `/api/experts/table/rooms/${id(roomId)}/keep`, {}),
  messenger: (roomId: string, on: boolean) => api.request<TableRoom>("PUT", `/api/experts/table/rooms/${id(roomId)}/messenger`, { on }),
});

export type TableApi = ReturnType<typeof tableApi>;
