// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AGY_OWN_TOOLS, type CatalogService, type ConnectionCell, type ConnectionRow, type ConnectionsView } from "@workbench/contracts";
import type { ConnectionsApi } from "../connections.ts";
import { attentionOf, summaryLine } from "../connections.ts";
import { ConnectionsSection } from "./ConnectionsSection.tsx";
import { KeyButton } from "./KeyButton.tsx";
import { NewConnection } from "./NewConnection.tsx";
import { CLAUDE_FAIL_OPEN, PersonalToolsQuestion, foundLine } from "./PersonalToolsQuestion.tsx";
import { SIGN_IN_CONTINUE, SignInCard } from "./SignInCard.tsx";
import { ConnectionsContext } from "../connections.ts";

// 0.6.2 C·D·F on screen: the question, 설정 › 연결's rows (one word per engine, a switch each, one key per row), the key
// button's popup, and 새로 연결 (each engine's route or its plain reason; an address added by each engine's own command).

beforeEach(() => { HTMLDialogElement.prototype.showModal = function () { this.open = true; }; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const cell = (state: ConnectionCell["state"], over: Partial<ConnectionCell> = {}): ConnectionCell => ({ state, reason: null, on: state !== "off", source: "user", at: 1, ...over });
const row = (name: string, over: Partial<ConnectionRow> = {}): ConnectionRow => ({ name, kind: "server", transport: "stdio", claude: null, codex: null, gemini: null, fresh: false, ...over });
const engine = (over = {}) => ({ installed: true, loggedIn: true, hooks: 0, checking: false, checkedAt: 1, note: null, ...over });
function viewOf(over: Partial<ConnectionsView> = {}): ConnectionsView {
  return {
    choice: { answer: "pick", answeredAt: 1, known: ["achmage", "lightpanda", "figma", "claude.ai Notion"], engines: {
      claude: { on: true, hooks: false, off: [], only: ["achmage", "claude.ai Notion", "lightpanda", "new-one"] }, codex: { on: true, hooks: false, off: [], only: ["achmage", "figma"] }, gemini: { on: true, hooks: false, off: ["lightpanda"], only: ["achmage"] },
    } },
    ask: false,
    found: { servers: ["achmage", "lightpanda"], connectors: 1, hooks: 13 },
    engines: { claude: engine({ hooks: 13 }), codex: engine(), gemini: engine() },
    rows: [
      row("achmage", { claude: cell("connected"), codex: cell("connected"), gemini: cell("supplied") }),
      row("lightpanda", { claude: cell("failed", { reason: "spawn lightpanda ENOENT" }), gemini: cell("off", { on: false }) }),
      row("figma", { transport: "http", codex: cell("needsAuth") }),
      row("new-one", { claude: cell("connected"), fresh: true }),
      row("claude.ai Notion", { kind: "connector", transport: "connector", claude: cell("needsAuth", { source: "claudeai" }) }),
    ],
    codexApps: null,
    codexAppsNote: "Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다.",
    ...over,
  };
}

function fakeConnections(view: ConnectionsView | null, extra: Partial<ConnectionsApi["api"]> = {}) {
  const api = {
    switchConnection: vi.fn(async () => view!),
    answerConnections: vi.fn(async () => view!),
    connectionCatalog: vi.fn(async (): Promise<CatalogService[]> => []),
    startCatalog: vi.fn(async () => ({ kind: "url" as const, url: "https://claude.ai/customize/connectors", message: "claude.ai에서 연결을 마치고 돌아와 다시 확인을 누르세요." })),
    previewAddServer: vi.fn(async () => ({ commands: [{ provider: "claude" as const, command: "claude mcp add --transport http --scope user notion https://mcp.notion.com/mcp", visible: false }] })),
    addServer: vi.fn(async () => ({ results: [{ provider: "claude" as const, ok: true, message: "Claude에 추가했습니다.", terminal: null, canSignIn: true }] })),
    request: vi.fn(async (_method: string, path: string) => path === "/api/channels/credentials" ? { entries: [{ id: "a" }, { id: "b" }], waiting: [], locked: false } : path === "/api/channels" ? { bots: [] } : null),
    imageUpload: vi.fn(async () => ({ configured: false })),
    checkImageUpload: vi.fn(async () => ({ ok: true, steps: [] })),
    ...extra,
  };
  const connections: ConnectionsApi = {
    view, error: "", api: api as never,
    opened: vi.fn(), check: vi.fn(async () => undefined), set: vi.fn(),
    connect: vi.fn(async () => ({ kind: "url" as const, url: "https://auth.example.test", message: "브라우저에서 로그인을 마치면 저절로 바뀝니다." })),
    onStart: vi.fn(),
  };
  return { connections, api };
}
const engineActions = { install: vi.fn(), login: vi.fn(), loginCode: vi.fn(async () => undefined), cancelLogin: vi.fn(), openUrl: vi.fn(), copy: vi.fn() };
const pc = { onMessenger: vi.fn(), onDevices: vi.fn(), onDropbox: vi.fn(), onImageUpload: vi.fn(), onEngines: vi.fn() };
const section = async (connections: ConnectionsApi) => { await act(async () => { render(<ConnectionsSection connections={connections} providers={{}} engineActions={engineActions} browser={null} browserActions={{} as never} pc={pc} />); }); };

it("the question names what was found in one line, without middle dots; 예, 고르기 (everything checked, by engine) and 나중에", async () => {
  const view = viewOf({ ask: true, choice: { ...viewOf().choice, answer: null } });
  expect(foundLine(view)).toBe("찾은 것: achmage, lightpanda, Claude 계정 커넥터 1개, 훅 13개");
  const onAnswer = vi.fn(async () => undefined);
  render(<PersonalToolsQuestion view={view} onAnswer={onAnswer} autoFocus />);
  expect(document.activeElement?.textContent).toBe("예");
  fireEvent.click(screen.getByRole("button", { name: "고르기" }));
  const claude = screen.getByRole("group", { name: "Claude" });
  expect(within(claude).getAllByRole("checkbox").every((box) => (box as HTMLInputElement).checked)).toBe(true);
  fireEvent.click(within(claude).getByRole("checkbox", { name: "lightpanda" }));
  // What is not checked stays off, new servers too; Claude with a claude.ai connector checked is said to be open to new ones.
  expect(document.body.textContent).toContain("고르지 않은 것과 나중에 새로 생긴 서버는 쓰지 않습니다.");
  expect(document.body.textContent).toContain(CLAUDE_FAIL_OPEN);
  fireEvent.click(within(claude).getByRole("checkbox", { name: "Notion" }));
  expect(document.body.textContent).not.toContain(CLAUDE_FAIL_OPEN);
  fireEvent.click(within(claude).getByRole("checkbox", { name: "Notion" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "이대로 쓰기" })); });
  expect(onAnswer).toHaveBeenCalledWith("pick", { claude: { servers: ["achmage", "new-one", "claude.ai Notion"], hooks: true }, codex: { servers: ["achmage", "figma"], hooks: false }, gemini: { servers: ["achmage", "lightpanda"] } });
  cleanup();
  const later = vi.fn(async () => undefined);
  render(<PersonalToolsQuestion view={view} onAnswer={later} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "나중에" })); });
  expect(later).toHaveBeenCalledWith("later", undefined);
});

it("내 도구: one word per engine with its own switch, the engine's reason under a failed row, one key per row, 새로 찾음", async () => {
  const { connections, api } = fakeConnections(viewOf());
  await section(connections);
  expect(connections.opened).toHaveBeenCalled();
  const table = screen.getByRole("table", { name: "내 도구" });
  const words = (name: string) => [...table.querySelectorAll(`[data-name="${name}"] .conn-cell`)].map((node) => node.textContent);
  expect(words("achmage")).toEqual(["연결됨", "연결됨", "전달함"]);
  expect(words("lightpanda")).toEqual(["연결 실패", "—", "꺼짐"]);
  expect(table.querySelector('[data-name="lightpanda"] .conn-reason')!.textContent).toBe("Claude: spawn lightpanda ENOENT");
  expect(table.querySelector('[data-name="new-one"] .conn-new-mark')!.textContent).toBe("새로 찾음");
  // figma needs a Codex sign-in: its key is 연결 (the engine's own sign-in, on this click).
  await act(async () => { fireEvent.click(within(table.querySelector('[data-name="figma"]') as HTMLElement).getByRole("button", { name: "연결" })); });
  expect(connections.connect).toHaveBeenCalledWith("codex", "figma");
  // A failed one: 다시 연결 reads again.
  await act(async () => { fireEvent.click(within(table.querySelector('[data-name="lightpanda"]') as HTMLElement).getByRole("button", { name: "다시 연결" })); });
  expect(connections.check).toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("switch", { name: "achmage, Codex에서 쓰기" })); });
  expect(api.switchConnection).toHaveBeenCalledWith({ provider: "codex", name: "achmage", on: false });
  // A kept list is fail-closed; Claude keeps a claude.ai connector here, so the page says where it is not (M1, L1).
  expect(document.body.textContent).toContain("나중에 새로 생긴 서버는 여기서 켜기 전까지 쓰지 않습니다");
  expect(document.body.textContent).toContain(CLAUDE_FAIL_OPEN);
  // agy's own servers and plugins run in every Gemini conversation (M2).
  expect(document.body.textContent).toContain(AGY_OWN_TOOLS);
  // 계정 커넥터: claude.ai's, with its own key; Codex's one honest line.
  expect(screen.getByText("Notion")).toBeTruthy();
  expect(document.body.textContent).toContain("Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다.");
  // Hooks have their own switch per engine.
  expect(screen.getByRole("switch", { name: "Claude 훅 쓰기" })).toBeTruthy();
});

it("no tools yet (F4): the empty line teaches the next step and 새로 연결 is the main key", async () => {
  const { connections } = fakeConnections(viewOf({ rows: [], found: { servers: [], connectors: 0, hooks: 0 } }));
  await section(connections);
  const empty = document.querySelector(".conn-empty")!;
  expect(empty.textContent).toContain("아직 Workbench에서 쓸 내 MCP 서버가 없습니다.");
  expect(within(empty as HTMLElement).getByRole("button", { name: "새로 연결" }).classList.contains("primary")).toBe(true);
});

it("the key button: what needs the person first, each with its key; nothing to fix says so in one line (F4); the vault and 전체 보기", async () => {
  const { connections } = fakeConnections(viewOf());
  const onAll = vi.fn(), onNew = vi.fn(), onVault = vi.fn();
  render(<KeyButton connections={connections} onAll={onAll} onNew={onNew} onVault={onVault} />);
  const button = screen.getByRole("button", { name: "연결, 손볼 것 3개" });
  await act(async () => { fireEvent.click(button); });
  expect(connections.opened).toHaveBeenCalled();
  const needs = screen.getByRole("list", { name: "손볼 연결" });
  expect(within(needs).getAllByRole("listitem").map((item) => item.querySelector(".key-need-text")!.textContent)).toEqual([
    "lightpandaClaude, 연결 실패: spawn lightpanda ENOENT", "figmaCodex, 로그인 필요", "NotionClaude, 로그인 필요",
  ]);
  expect(document.querySelector(".key-vault-count")!.textContent).toBe("항목 2개");
  fireEvent.click(screen.getByRole("button", { name: "전체 보기" }));
  expect(onAll).toHaveBeenCalled();
  cleanup();
  const calm = fakeConnections(viewOf({ rows: [row("achmage", { claude: cell("connected") })] }));
  render(<KeyButton connections={calm.connections} onAll={onAll} onNew={onNew} onVault={onVault} />);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "연결과 비밀 보관함" })); });
  expect(screen.getByText("손볼 연결이 없습니다.")).toBeTruthy();
  expect(summaryLine(calm.connections.view)).toBe("켜 둔 도구 1개, 손볼 것 없습니다.");
  expect(attentionOf(calm.connections.view)).toEqual([]);
});

it("새로 연결 (F1): each engine's route or the plain reason there is none; the key starts it on the click", async () => {
  const catalog: CatalogService[] = [{ id: "gmail", name: "Gmail", routes: [
    { provider: "claude", action: "claudePage", label: "claude.ai에서 연결", command: null, note: "claude.ai의 커넥터 화면에서 연결한 뒤 돌아와 다시 확인을 누르세요.", connected: false },
    { provider: "codex", action: null, label: null, command: null, note: "Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다.", connected: false },
    { provider: "gemini", action: "geminiPlugin", label: "agy 플러그인 설치", command: "agy plugin install gmail@antigravity-plugins-official", note: "터미널 탭에서 설치합니다.", connected: false },
  ] }];
  const { connections, api } = fakeConnections(viewOf(), { connectionCatalog: vi.fn(async () => catalog) });
  await act(async () => { render(<NewConnection connections={connections} onClose={() => undefined} />); });
  const gmail = document.querySelector('[data-service="gmail"]') as HTMLElement;
  expect([...gmail.querySelectorAll(".conn-route")].map((route) => route.getAttribute("data-way"))).toEqual(["claudePage", "none", "geminiPlugin"]);
  expect(gmail.querySelector('[data-provider="codex"]')!.textContent).toContain("Codex 계정 커넥터는 Codex 설정에서 꺼져 있습니다.");
  expect(gmail.querySelector('[data-provider="gemini"] code')!.textContent).toBe("agy plugin install gmail@antigravity-plugins-official");
  await act(async () => { fireEvent.click(within(gmail).getByRole("button", { name: "claude.ai에서 연결" })); });
  expect(api.startCatalog).toHaveBeenCalledWith("gmail", "claude");
  expect(connections.onStart).toHaveBeenCalledWith(expect.objectContaining({ kind: "url", url: "https://claude.ai/customize/connectors" }));
});

it("MCP 주소로 추가 (F2): checks the name and the address, shows the exact commands, then runs them; the result offers the sign-in", async () => {
  const { connections, api } = fakeConnections(viewOf());
  await act(async () => { render(<NewConnection connections={connections} onClose={() => undefined} startWith="url" />); });
  const form = screen.getByRole("form", { name: "MCP 주소로 추가" });
  fireEvent.change(within(form).getByRole("textbox", { name: "이름" }), { target: { value: "-bad" } });
  expect(within(form).getByText("이름은 영문, 숫자, -, _ 로 64자까지 쓰고 -로 시작하지 않습니다.")).toBeTruthy();
  fireEvent.change(within(form).getByRole("textbox", { name: "이름" }), { target: { value: "notion" } });
  fireEvent.change(within(form).getByRole("textbox", { name: "주소" }), { target: { value: "http://mcp.notion.com/mcp" } });
  expect(within(form).getByText("https:// 로 시작하는 주소만 넣을 수 있습니다.")).toBeTruthy();
  fireEvent.change(within(form).getByRole("textbox", { name: "주소" }), { target: { value: "https://mcp.notion.com/mcp" } });
  await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "명령 보기" })); });
  expect(api.previewAddServer).toHaveBeenCalledWith("notion", "https://mcp.notion.com/mcp", ["claude", "codex"]);
  expect(form.querySelector(".conn-add-commands code")!.textContent).toBe("claude mcp add --transport http --scope user notion https://mcp.notion.com/mcp");
  expect(api.addServer).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "이대로 추가" })); });
  expect(api.addServer).toHaveBeenCalledWith("notion", "https://mcp.notion.com/mcp", ["claude", "codex"]);
  await act(async () => { fireEvent.click(within(form).getByRole("button", { name: "로그인" })); });
  expect(connections.connect).toHaveBeenCalledWith("claude", "notion");
});

it("E1 · 0.6.4 P4: the sign-in card offers 다시 로그인 (the same connect key, on the click); once the server reads 연결됨 the work goes on by itself", async () => {
  const item = { kind: "notice" as const, id: "signin:claude:claude.ai Notion:k1", level: "info" as const, text: "Notion 로그인이 필요합니다", at: 1, signIn: { provider: "claude" as const, server: "claude.ai Notion", connector: true } };
  const send = vi.fn(async () => ({ delivery: "sent" }));
  const { connections } = fakeConnections(viewOf(), { send } as never);
  const view = render(<ConnectionsContext.Provider value={connections}><SignInCard item={item} sessionId="s1" /></ConnectionsContext.Provider>);
  expect(screen.getByText("Notion 로그인이 필요합니다")).toBeTruthy();
  expect(screen.getByText(/로그인하면 하던 일을 스스로 이어 갑니다/)).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "다시 로그인" })); });
  expect(connections.connect).toHaveBeenCalledWith("claude", "claude.ai Notion");
  expect(send).not.toHaveBeenCalled();
  const signedIn = fakeConnections(viewOf({ rows: [row("claude.ai Notion", { kind: "connector", claude: cell("connected") })] }), { send } as never);
  await act(async () => { view.rerender(<ConnectionsContext.Provider value={signedIn.connections}><SignInCard item={item} sessionId="s1" /></ConnectionsContext.Provider>); });
  expect(screen.getByText("Notion에 로그인했습니다")).toBeTruthy();
  // Sent once, with an id of the card's own: another window sending the same is a duplicate for the gateway.
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith("s1", "signin-continue:signin:claude:claude.ai Notion:k1", SIGN_IN_CONTINUE);
  expect(screen.getByText("하던 일을 이어 갑니다.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  await act(async () => { view.rerender(<ConnectionsContext.Provider value={signedIn.connections}><SignInCard item={item} sessionId="s1" /></ConnectionsContext.Provider>); });
  expect(send).toHaveBeenCalledTimes(1);
  cleanup();
  // A card whose sign-in was done elsewhere (nothing pressed here): nothing is sent by itself; one button goes on.
  const later = vi.fn(async () => ({ delivery: "sent" }));
  const already = fakeConnections(viewOf({ rows: [row("claude.ai Notion", { kind: "connector", claude: cell("connected") })] }), { send: later } as never);
  render(<ConnectionsContext.Provider value={already.connections}><SignInCard item={item} sessionId="s1" /></ConnectionsContext.Provider>);
  expect(later).not.toHaveBeenCalled();
  expect(screen.getByText("로그인되어 있습니다.")).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "이어서 진행" })); });
  expect(later).toHaveBeenCalledTimes(1);
  cleanup();
  // On a phone joined to the PC (no connections here): the card says where to sign in, without a key.
  render(<SignInCard item={item} />);
  expect(screen.getByText("이 PC의 앱에서 설정 › 연결을 열어 로그인하세요.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

// 0.6.4 B4: 설정 › 연결 shows the web tabs' sign-ins (cookie names and domains only, read by the shell).
it("웹 탭 로그인 lists each site as 연결됨 or 로그인 안 됨 with 로그인, and says the AI's browser signs in separately", async () => {
  const { connections } = fakeConnections(viewOf());
  const read = vi.fn(async () => [{ domain: "google.com", name: "SID" }, { domain: "github.com", name: "user_session" }, { domain: "dropbox.com", name: "jar" }]);
  const open = vi.fn();
  await act(async () => { render(<ConnectionsSection connections={connections} providers={{}} engineActions={engineActions} browser={null} browserActions={{} as never} pc={pc} webTabs={{ read, open }} />); });
  const group = screen.getByRole("region", { name: "웹 탭 로그인" });
  const rowOf = (label: string) => within(group).getByText(label, { selector: ".settings-row *" }).closest(".settings-row") as HTMLElement;
  for (const label of ["Google", "GitHub", "Dropbox"]) { expect(rowOf(label).textContent).toContain("연결됨"); expect(within(rowOf(label)).queryByRole("button", { name: "로그인" })).toBeNull(); }
  for (const label of ["네이버", "Notion", "Slack", "Microsoft"]) expect(rowOf(label).textContent).toContain("로그인 안 됨");
  expect(group.textContent).toContain("AI가 쓰는 브라우저는 로그인을 따로 보관합니다");
  fireEvent.click(within(rowOf("Notion")).getByRole("button", { name: "로그인" }));
  expect(open).toHaveBeenCalledWith("https://www.notion.so/login");
  read.mockResolvedValueOnce([...await read(), { domain: "notion.so", name: "token_v2" }]);
  await act(async () => fireEvent.click(within(group).getByRole("button", { name: "다시 확인" })));
  expect(rowOf("Notion").textContent).toContain("연결됨");
});

it("웹 탭 로그인 says when it cannot tell, and is absent where there are no web tabs", async () => {
  const { connections } = fakeConnections(viewOf());
  await act(async () => { render(<ConnectionsSection connections={connections} providers={{}} engineActions={engineActions} browser={null} browserActions={{} as never} pc={pc} webTabs={{ read: async () => null, open: vi.fn() }} />); });
  const group = screen.getByRole("region", { name: "웹 탭 로그인" });
  expect(group.textContent).toContain("웹 탭을 하나 열어 두면 확인합니다.");
  expect(within(group).queryByText("Google")).toBeNull();
  cleanup();
  await section(connections);
  expect(screen.queryByRole("region", { name: "웹 탭 로그인" })).toBeNull();
});
