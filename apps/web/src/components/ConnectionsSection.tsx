import { useEffect, useState, type ReactNode } from "react";
import { AGY_OWN_TOOLS, SIGN_IN_SITES, signedIn, type AgentBrowserStatus, type CookieMark, type ChannelsState, type ConnectionCell, type ConnectionRow, type ConnectionsView, type ImageUploadView, type Provider, type ProviderStatus } from "@workbench/contracts";
import type { DropboxState } from "../../../../packages/contracts/src/dropbox.ts";
import type { TailscaleState } from "../host-connections.ts";
import { ENGINE_NAME, ENGINES, STATE_TONE, STATE_WORD, type ConnectionsApi } from "../connections.ts";
import { BrowserLogin, type BrowserActions } from "./BrowserPill.tsx";
import { EngineCard, engineState, type EngineActions } from "./EngineSetup.tsx";
import { EngineMark } from "./EngineMark.tsx";
import type { GeminiActions } from "./GeminiSetup.tsx";
import { Icon } from "./Icon.tsx";
import { NewConnection } from "./NewConnection.tsx";
import { CLAUDE_FAIL_OPEN, claudeFailOpen, PersonalToolsQuestion } from "./PersonalToolsQuestion.tsx";
import { SettingsGroup, SettingsRow, SettingsSwitch } from "./SettingsSheet.tsx";
import { Menu, MenuItem, MenuSeparator, useMenuTrigger } from "./ui/Menu.tsx";
import "../styles/connections.css";

// 설정 › 연결 (0.6.2 D·F): one list in four groups — AI 엔진 (the existing login rows), 내 도구 (the person's own MCP
// servers × engine, live), 계정 커넥터 (claude.ai, Codex apps), 이 PC와 기기 (what is already here, each with its own key).
// 새로 연결 sits on top. The words: 연결됨 / 로그인 필요 / 연결 실패 / 꺼짐 / 확인 중 / 전달함 (Gemini only).

const fail = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

function Chip({ cell }: { cell: ConnectionCell }) {
  return <span className="conn-chip" data-state={cell.state} data-tone={STATE_TONE[cell.state] || undefined}>
    <span className="conn-dot" aria-hidden />{STATE_WORD[cell.state]}
  </span>;
}

/** One engine's cell: its word and its own switch (a server not configured for that engine: a dash). */
function Cell({ provider, row, cell, onSwitch }: { provider: Provider; row: ConnectionRow; cell: ConnectionCell | null; onSwitch(on: boolean): void }) {
  if (!cell) return <span className="conn-cell conn-cell-none" data-provider={provider} aria-label={`${ENGINE_NAME[provider]}: 없음`}>—</span>;
  return <span className="conn-cell" data-provider={provider}>
    <Chip cell={cell} />
    <SettingsSwitch label={`${row.name}, ${ENGINE_NAME[provider]}에서 쓰기`} checked={cell.on} onChange={onSwitch} />
  </span>;
}

/** The row's one key: sign in where an engine asks for it, connect again where it failed. */
function primaryOf(row: ConnectionRow): { provider: Provider; label: string; kind: "signIn" | "again" } | null {
  for (const provider of ENGINES) {
    const cell = row[provider];
    if (cell?.on && cell.state === "needsAuth") return { provider, label: "연결", kind: "signIn" };
  }
  for (const provider of ENGINES) {
    const cell = row[provider];
    if (cell?.on && cell.state === "failed") return { provider, label: "다시 연결", kind: "again" };
  }
  return null;
}

function RowMenu({ row, connections, onCopy, onSwitch }: { row: ConnectionRow; connections: ConnectionsApi; onCopy?: (name: string, to: "claude" | "codex") => void; onSwitch(provider: Provider, on: boolean): void }) {
  const menu = useMenuTrigger();
  const remote = row.transport === "http" || row.transport === "sse" || row.transport === "streamable_http";
  const cells = ENGINES.filter((provider) => row[provider]);
  return <>
    <button type="button" ref={menu.anchorRef} className="icon-button conn-row-menu" aria-label={`${row.name} 더 보기`} title="더 보기" {...menu.triggerProps}><Icon name="dots" size={16} /></button>
    <Menu {...menu.menuProps} label={`${row.name} 메뉴`}>
      {cells.map((provider) => <MenuItem key={provider} checked={row[provider]!.on} onSelect={() => onSwitch(provider, !row[provider]!.on)}>{ENGINE_NAME[provider]}에서 쓰기</MenuItem>)}
      {cells.some((provider) => row[provider]!.on) ? <MenuItem onSelect={() => { for (const provider of cells) if (row[provider]!.on) onSwitch(provider, false); }}>모두 끄기</MenuItem> : null}
      {remote || row.kind === "connector" || cells.includes("gemini") ? <MenuSeparator /> : null}
      {row.claude && (remote || row.kind === "connector") ? <MenuItem onSelect={() => void connections.connect("claude", row.name)}>{row.kind === "connector" ? "claude.ai에서 관리" : "Claude에서 다시 로그인"}</MenuItem> : null}
      {row.codex && remote ? <MenuItem onSelect={() => void connections.connect("codex", row.name)}>Codex에서 다시 로그인</MenuItem> : null}
      {row.gemini ? <MenuItem onSelect={() => void connections.connect("gemini", row.name)}>agy에서 확인 (/mcp)</MenuItem> : null}
      {onCopy && row.kind === "server" && Boolean(row.claude) !== Boolean(row.codex) ? <><MenuSeparator /><MenuItem onSelect={() => onCopy(row.name, row.claude ? "codex" : "claude")}>{row.claude ? "Codex" : "Claude"}에도 추가</MenuItem></> : null}
    </Menu>
  </>;
}

export type PcActions = {
  onMessenger(): void;
  onDevices(): void;
  onDropbox(): void;
  onImageUpload(): void;
  onEngines(): void;
};

/** 웹 탭 로그인 (0.6.4 B4): what the web tabs' profile is signed in to, read by the desktop shell (names and domains only). */
export type WebTabSignIns = {
  read(): Promise<CookieMark[] | null>;
  /** Opens a site's sign-in page in a web tab. */
  open(url: string): void;
};

export function ConnectionsSection({ connections, providers, engineActions, gemini, browser, browserActions, pc, copyMcp, startNew = false, webTabs }: {
  connections: ConnectionsApi;
  providers: Partial<Record<Provider, ProviderStatus>>;
  engineActions: EngineActions;
  gemini?: GeminiActions;
  browser: AgentBrowserStatus | null;
  browserActions: BrowserActions;
  pc: PcActions;
  /** "다른 엔진에도 추가" (the MCP·스킬 표's copy, kept): through that engine's own command, after the person confirms here. */
  copyMcp?: (name: string, to: "claude" | "codex") => Promise<void>;
  /** Opened from the key button's 새로 연결. */
  startNew?: boolean;
  /** Absent where there are no web tabs (a phone, a detached session window). */
  webTabs?: WebTabSignIns;
}) {
  const view = connections.view;
  const [adding, setAdding] = useState(startNew);
  const [problem, setProblem] = useState(""), [said, setSaid] = useState("");
  const [copying, setCopying] = useState<{ name: string; to: "claude" | "codex" } | null>(null);
  useEffect(() => { connections.opened(); /* the page opened: the gateway may read (at most once a minute) */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (run: () => Promise<ConnectionsView | unknown>) => {
    setProblem(""); setSaid("");
    try { const next = await run(); if (next && typeof next === "object" && "rows" in next) connections.set(next as ConnectionsView); }
    catch (reason) { setProblem(fail(reason)); }
  };
  const switchServer = (provider: Provider, name: string, on: boolean) => void act(() => connections.api.switchConnection({ provider, name, on }));
  const press = async (row: ConnectionRow) => {
    const key = primaryOf(row);
    if (!key) return;
    setProblem(""); setSaid("");
    try {
      if (key.kind === "signIn") setSaid((await connections.connect(key.provider, row.name)).message);
      else { await connections.check(); setSaid("다시 확인합니다. 1분에 한 번까지 읽습니다."); }
    } catch (reason) { setProblem(fail(reason)); }
  };
  const servers = view?.rows.filter((row) => row.kind === "server") ?? [];
  const connectors = view?.rows.filter((row) => row.kind === "connector") ?? [];
  const shownEngines = ENGINES.filter((provider) => provider !== "gemini" || view?.engines.gemini.installed);
  const checking = view ? ENGINES.some((provider) => view.engines[provider].checking) : true;

  return <>
    <p className="settings-lead">AI 엔진과 내 도구, 계정 커넥터의 연결 상태를 한곳에서 봅니다. 로그인은 각 서비스의 화면에서 합니다.</p>
    <div className="conn-top">
      <button type="button" className={`button${servers.length || connectors.length ? "" : " primary"}`} aria-expanded={adding} onClick={() => setAdding(!adding)}><Icon name="plus" size={16} /> 새로 연결</button>
      {view?.engines.claude.checkedAt || view?.engines.codex.checkedAt ? <span className="conn-when">{checking ? "확인하는 중…" : `마지막 확인 ${clock(Math.max(view.engines.claude.checkedAt ?? 0, view.engines.codex.checkedAt ?? 0))}`}</span> : null}
    </div>
    {adding ? <NewConnection connections={connections} onClose={() => setAdding(false)} /> : null}
    {connections.error ? <p className="settings-error" role="alert">{connections.error}</p> : null}
    {problem ? <p className="notice notice-error compact" role="alert">{problem}</p> : null}
    {said ? <p className="conn-said" role="status">{said}</p> : null}
    {view?.ask ? <PersonalToolsQuestion view={view} onAnswer={async (answer, picks) => { connections.set(await connections.api.answerConnections(answer, picks)); }} /> : null}
    {copying && copyMcp ? <div className="integration-confirm" role="alertdialog" aria-label="쓰기 확인">
      <pre>{`${copying.to === "claude" ? "Claude" : "Codex"}에도 MCP 서버 '${copying.name}'을(를) 추가합니다.\n방법: ${copying.to === "claude" ? "claude mcp add-json --scope user" : "codex mcp add"} (그 엔진의 공식 명령)`}</pre>
      <div className="integration-confirm-actions">
        <button type="button" className="button small primary" onClick={() => { const target = copying; setCopying(null); void copyMcp(target.name, target.to).catch((reason) => setProblem(fail(reason))); }}>그대로 쓰기</button>
        <button type="button" className="button small" onClick={() => setCopying(null)}>취소</button>
      </div>
    </div> : null}

    <SettingsGroup title="AI 엔진">
      {(["claude", "codex"] as const).map((provider) => <EngineCard key={provider} provider={provider} status={providers[provider]} actions={engineActions} />)}
      {/* Gemini's full card (its opt-in and Google's terms) stays in AI 엔진; here its state and the way there. */}
      {gemini ? <div className="setup-engine" data-provider="gemini"><SettingsRow mark={<EngineMark provider="gemini" size={16} />} label="Gemini" state={engineState(providers.gemini)}
        hint={providers.gemini?.gemini?.googleOptIn ? "Google 계정으로 씁니다. 동의와 로그인은 AI 엔진에서 합니다." : "쓰려면 AI 엔진에서 안내를 읽고 동의해 주세요."}
        control={<button type="button" className="button small" onClick={pc.onEngines}>AI 엔진에서 열기</button>} /></div> : null}
    </SettingsGroup>

    <SettingsGroup title="내 도구" action={<button type="button" className="text-button" disabled={!view} onClick={() => void connections.check()}>다시 확인</button>}>
      {!view ? <SettingsRow label="내 도구" hint="이 컴퓨터에서 확인하는 중입니다." /> : !servers.length ? <div className="conn-empty">
        <p>아직 Workbench에서 쓸 내 MCP 서버가 없습니다. 자주 쓰는 서비스나 MCP 주소로 시작하세요.</p>
        {adding ? null : <button type="button" className="button primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> 새로 연결</button>}
      </div> : <div className="conn-table" role="table" aria-label="내 도구" data-engines={shownEngines.length}>
        <div className="conn-head" role="row">
          <span role="columnheader">이름</span>
          {shownEngines.map((provider) => <span key={provider} role="columnheader">{ENGINE_NAME[provider]}</span>)}
          <span role="columnheader" className="conn-sr">할 일</span>
        </div>
        {servers.map((row) => {
          const key = primaryOf(row);
          const reasons = shownEngines.flatMap((provider) => row[provider]?.on && row[provider]?.state === "failed" && row[provider]?.reason ? [`${ENGINE_NAME[provider]}: ${row[provider]!.reason}`] : []);
          return <div key={row.name} className="conn-row" role="row" data-name={row.name}>
            <span className="conn-name" role="cell">
              <strong>{row.name}</strong>{row.fresh ? <span className="conn-new-mark">새로 찾음</span> : null}
              <small className="conn-detail">{[row.transport === "stdio" ? "이 PC에서 실행" : row.transport ? "원격 서버" : null].filter(Boolean).join("")}</small>
            </span>
            {shownEngines.map((provider) => <span role="cell" key={provider}><Cell provider={provider} row={row} cell={row[provider]} onSwitch={(on) => switchServer(provider, row.name, on)} /></span>)}
            <span className="conn-actions" role="cell">
              {key ? <button type="button" className="button small" onClick={() => void press(row)}>{key.label}</button> : null}
              <RowMenu row={row} connections={connections} onCopy={copyMcp ? (name, to) => setCopying({ name, to }) : undefined} onSwitch={(provider, on) => switchServer(provider, row.name, on)} />
            </span>
            {reasons.length ? <span className="conn-reason" role="cell">{reasons.join(" / ")}</span> : null}
          </div>;
        })}
      </div>}
      {view ? <EngineSwitches view={view} engines={shownEngines} act={act} connections={connections} /> : null}
      {view && servers.length && !view.engines.gemini.installed ? <p className="conn-note">Gemini(agy)가 이 컴퓨터에 없어 Gemini 열은 보이지 않습니다.</p> : null}
      {view && ENGINES.some((provider) => view.choice.engines[provider].on && view.choice.engines[provider].only) ? <p className="conn-note">{[
        "고른 것만 씁니다. 나중에 새로 생긴 서버는 여기서 켜기 전까지 쓰지 않습니다(‘새로 찾음’ 표시).",
        view.choice.engines.claude.on && claudeFailOpen(view.choice.engines.claude.only ?? []) ? CLAUDE_FAIL_OPEN : "",
      ].filter(Boolean).join(" ")}</p> : null}
      {view?.engines.gemini.installed ? <p className="conn-note">Gemini는 이 컴퓨터에서 실행하는 서버만 agy에게 넘깁니다(전달함). 실제 연결 상태는 agy의 /mcp에서 봅니다. {AGY_OWN_TOOLS}</p> : null}
    </SettingsGroup>

    <SettingsGroup title="계정 커넥터">
      {view?.engines.claude.installed ? <>
        {connectors.map((row) => <SettingsRow key={row.name} className="conn-connector" label={row.name.replace(/^claude\.ai /, "")} state={row.claude ? { text: STATE_WORD[row.claude.state], tone: STATE_TONE[row.claude.state] } : undefined}
          hint={`Claude 계정(claude.ai)의 커넥터${row.fresh ? ", 새로 찾음" : ""}`}
          control={<span className="conn-actions">
            {row.claude?.on && row.claude.state === "needsAuth" ? <button type="button" className="button small" onClick={() => void connections.connect("claude", row.name).then((start) => setSaid(start.message), (reason) => setProblem(fail(reason)))}>연결</button> : null}
            {row.claude ? <SettingsSwitch label={`${row.name}, Claude에서 쓰기`} checked={row.claude.on} onChange={(on) => switchServer("claude", row.name, on)} /> : null}
          </span>} />)}
        <SettingsRow label="Claude 계정 커넥터" hint={connectors.length ? "claude.ai에서 더하거나 다시 로그인하고, 돌아와 다시 확인을 누르세요." : "claude.ai에 연결해 둔 커넥터(Google Drive, Gmail 등)를 Workbench의 Claude 대화에서도 씁니다."}
          control={<button type="button" className="button small" onClick={() => connections.onStart({ kind: "url", url: "https://claude.ai/customize/connectors", message: "claude.ai에서 연결을 마치고 돌아와 다시 확인을 누르세요." })}>claude.ai에서 열기</button>} />
      </> : <SettingsRow label="Claude 계정 커넥터" hint="Claude Code가 이 컴퓨터에 없습니다." />}
      {view?.engines.codex.installed ? (view.codexApps ? view.codexApps.map((app) => <SettingsRow key={app.id} label={app.name} state={app.enabled && app.accessible ? { text: "연결됨", tone: "ok" } : { text: "연결 전" }} hint="Codex 계정 커넥터"
        control={!(app.enabled && app.accessible) && app.installUrl ? <button type="button" className="button small" onClick={() => connections.onStart({ kind: "url", url: app.installUrl!, message: "브라우저에서 연결을 마치고 돌아와 다시 확인을 누르세요." })}>Codex에서 연결</button> : undefined} />)
        : <SettingsRow label="Codex 계정 커넥터" hint={view.codexAppsNote ?? "Codex 계정 커넥터 목록을 읽는 중입니다."} />) : null}
    </SettingsGroup>

    {webTabs ? <WebTabGroup webTabs={webTabs} /> : null}

    <PcGroup api={connections} browser={browser} browserActions={browserActions} pc={pc} />
  </>;
}

/** 웹 탭 로그인: each known site, 연결됨 or 로그인 안 됨 with 「로그인」. Sign-ins live in the web tabs' profile and outlast restarts. */
function WebTabGroup({ webTabs }: { webTabs: WebTabSignIns }) {
  const [cookies, setCookies] = useState<CookieMark[] | null | undefined>(undefined);
  const [problem, setProblem] = useState("");
  const read = () => { setProblem(""); void webTabs.read().then(setCookies, (reason) => { setCookies(null); setProblem(fail(reason)); }); };
  useEffect(read, []); // eslint-disable-line react-hooks/exhaustive-deps -- read when the page opens; 다시 확인 reads again
  return <SettingsGroup title="웹 탭 로그인" action={<button type="button" className="text-button" disabled={cookies === undefined} onClick={read}>다시 확인</button>}>
    <p className="conn-note">웹 탭에서 로그인한 사이트입니다. 앱을 다시 시작해도 로그인이 남습니다. AI가 쓰는 브라우저는 로그인을 따로 보관합니다.</p>
    {problem ? <p className="settings-error" role="alert">{problem}</p> : null}
    {cookies === null && !problem ? <SettingsRow label="웹 탭 로그인" hint="웹 탭을 하나 열어 두면 확인합니다." /> : null}
    {cookies === null ? null : SIGN_IN_SITES.map((site) => {
      const on = cookies ? signedIn(site, cookies) : false;
      return <SettingsRow key={site.id} label={site.label} state={cookies === undefined ? { text: "확인 중" } : on ? { text: "연결됨", tone: "ok" } : { text: "로그인 안 됨" }}
        control={cookies && !on ? <button type="button" className="button small" onClick={() => webTabs.open(site.signInUrl)}>로그인</button> : undefined} />;
    })}
  </SettingsGroup>;
}

/** Each engine as a whole: load the person's tools at all (0.5.3's switch), and their hooks. */
function EngineSwitches({ view, engines, act, connections }: { view: ConnectionsView; engines: Provider[]; act(run: () => Promise<unknown>): Promise<void>; connections: ConnectionsApi }) {
  return <div className="conn-engines" aria-label="엔진마다">
    {engines.filter((provider) => view.engines[provider].installed).map((provider) => {
      const choice = view.choice.engines[provider];
      const hooks = provider === "gemini" ? 0 : view.engines[provider].hooks;
      return <div key={provider} className="conn-engine" data-provider={provider}>
        <SettingsRow label={`${ENGINE_NAME[provider]}에서 내 도구 쓰기`} hint={view.engines[provider].note ?? (choice.on ? "켜 둔 서버를 Workbench의 이 엔진 대화가 씁니다." : "이 엔진의 Workbench 대화는 내 서버를 띄우지 않습니다.")}
          control={<SettingsSwitch label={`${ENGINE_NAME[provider]}에서 내 도구 쓰기`} checked={choice.on} onChange={(on) => void act(() => connections.api.switchConnection({ provider, on }))} />} />
        {hooks && provider !== "gemini" ? <SettingsRow className="conn-hooks" label={`${ENGINE_NAME[provider]} 훅 ${hooks}개`} hint="설정 파일에 넣어 둔 훅을 Workbench 대화에서도 돌립니다."
          control={<SettingsSwitch label={`${ENGINE_NAME[provider]} 훅 쓰기`} checked={choice.on && choice.hooks} onChange={(on) => void act(() => connections.api.switchConnection({ provider, on, hooks: on }))} />} /> : null}
      </div>;
    })}
  </div>;
}

// ── 이 PC와 기기 (F3): what is already here, each with its own key (the existing handlers) ─────────────────────────

type Pc = { channels: ChannelsState | null; tailscale: TailscaleState | null; dropbox: DropboxState | null; images: ImageUploadView | null };

function PcGroup({ api: connections, browser, browserActions, pc }: { api: ConnectionsApi; browser: AgentBrowserStatus | null; browserActions: BrowserActions; pc: PcActions }) {
  const api = connections.api;
  const [state, setState] = useState<Pc>({ channels: null, tailscale: null, dropbox: null, images: null });
  const [said, setSaid] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const load = async () => {
    const [channels, tailscale, dropbox, images] = await Promise.all([
      api.request<ChannelsState>("GET", "/api/channels").catch(() => null),
      api.request<TailscaleState>("GET", "/api/devices/tailscale").catch(() => null),
      api.request<DropboxState>("GET", "/api/dropbox").catch(() => null),
      api.imageUpload().catch(() => null),
    ]);
    setState({ channels, tailscale, dropbox, images });
  };
  useEffect(() => { void load(); }, [api]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async (key: string, work: () => Promise<string>) => {
    setBusy(key); setSaid((current) => ({ ...current, [key]: "" }));
    try { const line = await work(); setSaid((current) => ({ ...current, [key]: line })); }
    catch (reason) { setSaid((current) => ({ ...current, [key]: fail(reason) })); }
    finally { setBusy(""); void load(); }
  };
  const note = (key: string) => said[key] ? <p className="settings-note" role="status">{said[key]}</p> : null;
  const bots = state.channels?.bots ?? [];
  const ts = state.tailscale;
  const tsWord: Record<string, string> = { missing: "설치 안 됨", stopped: "꺼짐", "needs-login": "로그인 필요", "no-https": "준비 덜 됨", ready: "켤 수 있음", opening: "여는 중", taken: "다른 곳이 씀", background: "켜짐", funnel: "공개됨", on: "켜짐", error: "확인 못 함" };
  const rows: ReactNode[] = [];
  rows.push(bots.length ? bots.map((bot) => {
    const stopped = bot.status.state === "stopped";
    return <SettingsRow key={bot.id} label={`메신저 (${bot.kind === "slack" ? "Slack" : "텔레그램"})`} state={bot.status.state === "connected" ? { text: "연결됨", tone: "ok" } : { text: stopped ? "꺼짐" : bot.status.state === "conflict" ? "충돌" : "다시 연결 중", tone: "warn" }}
      hint={bot.kind === "slack" ? bot.appName || bot.name : `@${bot.username}`}
      control={stopped && !bot.status.detail?.includes("토큰 바꾸기") ? <button type="button" className="button small" disabled={busy !== ""} onClick={() => void run(`bot:${bot.id}`, async () => { await api.request("POST", `/api/channels/${bot.kind}/bots/${encodeURIComponent(bot.id)}/reconnect`, {}); return "다시 연결하고 있습니다."; })}>다시 연결</button>
        : <button type="button" className="button small" onClick={pc.onMessenger}>열기</button>}
      detail={note(`bot:${bot.id}`)} />;
  }) : <SettingsRow key="messenger" label="메신저" state={{ text: "연결 안 됨" }} hint="텔레그램이나 Slack으로 이 PC의 AI에게 일을 시킵니다." control={<button type="button" className="button small" onClick={pc.onMessenger}>메신저 연결</button>} />);
  rows.push(<SettingsRow key="tailscale" label="테일스케일" state={ts ? { text: tsWord[ts.state] ?? ts.state, tone: ts.state === "on" || ts.state === "background" ? "ok" : ts.state === "ready" ? "" : "warn" } : { text: "확인 중" }}
    hint="휴대폰에서 이 작업실 화면을 그대로 엽니다."
    control={ts?.state === "ready" ? <button type="button" className="button small" disabled={busy !== ""} onClick={() => void run("tailscale", async () => { await api.request("POST", "/api/devices/tailscale/on", { command: (ts as { command: string[] }).command }); return "켰습니다. 휴대폰과 다른 기기에서 주소를 확인하세요."; })}>켜기</button>
      : <span className="conn-actions"><button type="button" className="button small" disabled={busy !== ""} onClick={() => void run("tailscale", async () => "다시 확인했습니다.")}>다시 확인</button><button type="button" className="text-button" onClick={pc.onDevices}>자세히</button></span>}
    detail={note("tailscale")} />);
  rows.push(<SettingsRow key="dropbox" label="Dropbox 폴더" state={state.dropbox?.selected ? { text: "연결됨", tone: "ok" } : { text: "연결 안 됨" }} hint={state.dropbox?.selected ? state.dropbox.selected.label : "Dropbox가 동기화하는 폴더의 문서를 그 자리에서 엽니다."}
    control={<button type="button" className="button small" aria-haspopup="dialog" onClick={pc.onDropbox}>{state.dropbox?.selected ? "Dropbox 폴더 바꾸기…" : "Dropbox 폴더 연결…"}</button>} />);
  rows.push(<SettingsRow key="images" label="그림 올리기" state={!state.images ? { text: "확인 중" } : state.images.configured ? { text: "Cloudflare R2", tone: "ok" } : { text: "작업 폴더에 저장" }}
    hint="Markdown 문서에 붙여 넣은 그림이 가는 곳입니다."
    control={state.images?.configured ? <button type="button" className="button small" disabled={busy !== ""} onClick={() => void run("images", async () => { const check = await api.checkImageUpload({} as never); return check.ok ? "올리고 읽고 지우기까지 확인했습니다." : check.steps.filter((step) => !step.ok).map((step) => step.message).join(" ") || "연결하지 못했습니다."; })}>연결 확인</button>
      : <button type="button" className="button small" aria-haspopup="dialog" onClick={pc.onImageUpload}>그림 올릴 곳 설정…</button>}
    detail={note("images")} />);
  rows.push(<SettingsRow key="browser" label="AI가 쓰는 브라우저 로그인" state={!browser ? { text: "확인 중" } : browser.engine === "lightpanda" ? { text: "로그인 없는 방식" } : browser.install.state === "ready" ? { text: browser.signedIn.length ? `${browser.signedIn.length}곳 로그인됨` : "로그인 전", tone: browser.signedIn.length ? "ok" : "" } : { text: "설치 필요", tone: "warn" }}
    hint={browser?.engine === "lightpanda" ? "지금은 로그인 없이 읽는 방식(Lightpanda)입니다. 로그인이 필요한 사이트는 AI 엔진에서 바꿉니다." : "AI와 같은 브라우저에 한 번 로그인해 두면 모든 대화가 씁니다."}
    control={browser?.engine === "lightpanda" || browser?.install.state !== "ready" ? <button type="button" className="button small" onClick={pc.onEngines}>AI 엔진에서 바꾸기</button> : undefined}
    detail={browser && browser.engine !== "lightpanda" && browser.install.state === "ready" ? <BrowserLogin status={browser} actions={browserActions} /> : undefined} />);
  return <SettingsGroup title="이 PC와 기기">{rows}</SettingsGroup>;
}

const clock = (at: number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
