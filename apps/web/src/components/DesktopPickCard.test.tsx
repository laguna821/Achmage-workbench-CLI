// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DesktopState, TranscriptItem } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { DesktopPickCard, DesktopPickContext } from "./DesktopPickCard.tsx";

// 0.6.2 E2: the engine asked for an app window before one was chosen: the card in the conversation asks the person.

afterEach(cleanup);
type Notice = Extract<TranscriptItem, { kind: "notice" }>;
const card = (over: Partial<Notice> = {}): Notice => ({ kind: "notice", id: "desktop-pick:1", level: "info", text: "이 대화가 쓸 앱 창을 골라 주세요.", at: 1, desktopPick: "open", ...over });
const desktop = (over: Partial<DesktopState> = {}): DesktopState => ({ version: "0.1.0", installed: true, installing: false, supported: true, platform: "linux-x64", permissionStatus: null, targets: [], receipts: [], inputOwner: null, error: null, ...over });
function gateway(state: DesktopState) {
  const calls: [string, string, unknown][] = [];
  let current = state;
  const request = vi.fn(async (method: string, path: string, body?: unknown) => {
    calls.push([method, path, body]);
    if (method === "GET" && path === "/api/desktop") return current;
    if (path === "/api/desktop/windows") return [{ id: "window-1", app_name: "Editor", title: "초안", pid: 1 }];
    if (path === "/api/desktop/install") { current = { ...current, installed: true }; return current; }
    return {};
  });
  return { api: { request } as unknown as Api, calls };
}
const mount = (item: Notice, api: Api | null) => render(<DesktopPickContext.Provider value={api}><DesktopPickCard item={item} sessionId="s1" /></DesktopPickContext.Provider>);

it("asks for the conversation's window and connects the one the person picks, naming the card", async () => {
  const { api, calls } = gateway(desktop());
  mount(card(), api);
  expect(screen.getByText("이 대화가 쓸 앱 창을 골라 주세요.")).toBeTruthy();
  await waitFor(() => expect(calls.some(([, path]) => path === "/api/desktop/windows")).toBe(true));
  const connect = screen.getByRole("button", { name: "이 창 연결" });
  expect(connect.hasAttribute("disabled")).toBe(true);
  fireEvent.click(await screen.findByRole("button", { name: "앱 창" }));
  fireEvent.click(screen.getByRole("option", { name: /초안/ }));
  fireEvent.click(screen.getByRole("button", { name: "이 창 연결" }));
  await waitFor(() => expect(calls).toContainEqual(["PUT", "/api/desktop/sessions/s1", { windowId: "window-1", headed: false, cardId: "desktop-pick:1" }]));
});

it("offers the official tool's install first when it is missing, then the windows", async () => {
  const { api, calls } = gateway(desktop({ installed: false }));
  mount(card(), api);
  fireEvent.click(await screen.findByRole("button", { name: "공식 도구 설치하고 앱 목록 보기" }));
  await waitFor(() => expect(calls.map(([method, path]) => `${method} ${path}`)).toContain("POST /api/desktop/install"));
  expect(await screen.findByRole("button", { name: "이 창 연결" })).toBeTruthy();
});

it("says where to pick without this PC's gateway, and shows a settled card as one line", () => {
  mount(card(), null);
  expect(screen.getByText(/PC의 Workbench 창에서/)).toBeTruthy();
  cleanup();
  mount(card({ desktopPick: "picked", text: "이 대화에 앱 창을 연결했습니다: Editor" }), null);
  expect(screen.getByRole("status").textContent).toContain("Editor");
  cleanup();
  mount(card({ desktopPick: "closed" }), null);
  expect(screen.getByRole("status").textContent).toContain("다시 고릅니다");
});
