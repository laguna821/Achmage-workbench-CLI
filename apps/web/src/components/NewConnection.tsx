import { useEffect, useState } from "react";
import { AGY_OWN_TOOLS, type AddCommand, type AddResult, type CatalogService, type Provider } from "@workbench/contracts";
import { ENGINE_NAME, ENGINES, type ConnectionsApi } from "../connections.ts";
import "../styles/connections.css";

// 0.6.2 F: 새로 연결. Common services through each engine's official route (claude.ai's connector page, agy's plugins,
// Codex's account connectors when they are on) — an engine without a route says so instead of disappearing — and a
// remote MCP server by its https address, added by each chosen engine's own command (shown before it runs).

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

function addressProblem(value: string): string {
  if (!value.trim()) return "";
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:") return "https:// 로 시작하는 주소만 넣을 수 있습니다.";
    if (url.username || url.password) return "주소에 아이디나 암호를 넣지 마세요. 로그인은 추가한 뒤 따로 합니다.";
    return "";
  } catch { return "주소를 확인해 주세요."; }
}

export function NewConnection({ connections, onClose, startWith = "catalog" }: { connections: ConnectionsApi; onClose(): void; startWith?: "catalog" | "url" }) {
  const [catalog, setCatalog] = useState<CatalogService[] | null>(null);
  const [problem, setProblem] = useState(""), [said, setSaid] = useState("");
  const [byUrl, setByUrl] = useState(startWith === "url");
  const view = connections.view;
  useEffect(() => {
    let live = true;
    void connections.api.connectionCatalog().then((next) => { if (live) setCatalog(next); }, (reason: unknown) => { if (live) setProblem(reason instanceof Error ? reason.message : String(reason)); });
    return () => { live = false; };
  }, [connections.api, view]);
  const start = async (service: string, provider: Provider) => {
    setProblem(""); setSaid("");
    try { const next = await connections.api.startCatalog(service, provider); connections.onStart(next); setSaid(next.message); }
    catch (reason) { setProblem(reason instanceof Error ? reason.message : String(reason)); }
  };
  return <section className="conn-new" aria-label="새로 연결">
    <div className="conn-new-head">
      <h3>새로 연결</h3>
      <button type="button" className="text-button" onClick={onClose}>닫기</button>
    </div>
    <p className="conn-lead">자주 쓰는 서비스는 각 엔진의 공식 연결 방법으로 붙입니다. 로그인은 각 서비스의 화면에서 하며, 암호를 이 앱에 넣지 않습니다.</p>
    {problem ? <p className="notice notice-error compact" role="alert">{problem}</p> : null}
    {said ? <p className="conn-said" role="status">{said}</p> : null}
    {!catalog ? <p className="conn-lead">불러오는 중…</p> : <div className="conn-catalog">
      {catalog.map((service) => <article key={service.id} className="conn-service" data-service={service.id}>
        <h4>{service.name}</h4>
        <ul className="conn-routes">
          {service.routes.map((route) => <li key={route.provider} className="conn-route" data-provider={route.provider} data-way={route.action ?? "none"}>
            <span className="conn-route-engine">{ENGINE_NAME[route.provider]}</span>
            <span className="conn-route-body">
              {route.connected ? <span className="conn-chip" data-tone="ok">연결됨</span> : null}
              {route.action ? <button type="button" className="button small" onClick={() => void start(service.id, route.provider)}>{route.label}</button> : null}
              {route.note ? <span className="conn-route-note">{route.note}</span> : null}
              {route.command ? <code className="conn-command" aria-label="실행할 명령">{route.command}</code> : null}
            </span>
          </li>)}
        </ul>
      </article>)}
      <article className="conn-service conn-service-url" data-service="url">
        <h4>MCP 주소로 추가</h4>
        <p className="conn-route-note">서비스가 알려 준 MCP 주소(https)로 넣습니다. 각 엔진의 공식 명령으로 추가하고, 로그인이 필요하면 바로 이어서 합니다.</p>
        {byUrl ? null : <button type="button" className="button small" onClick={() => setByUrl(true)}>주소로 추가</button>}
      </article>
    </div>}
    {byUrl ? <AddByAddress connections={connections} onDone={() => undefined} /> : null}
  </section>;
}

/** 「MCP 주소로 추가」: name, address, engines → the exact commands → run → sign in where the server asks for it. */
export function AddByAddress({ connections, onDone }: { connections: ConnectionsApi; onDone(): void }) {
  const view = connections.view;
  const installed = ENGINES.filter((provider) => view?.engines[provider].installed);
  const [name, setName] = useState(""), [url, setUrl] = useState("");
  const [engines, setEngines] = useState<Provider[]>(installed.filter((provider) => provider !== "gemini"));
  const [commands, setCommands] = useState<AddCommand[] | null>(null);
  const [results, setResults] = useState<AddResult[] | null>(null);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  const nameProblem = name && !NAME.test(name) ? "이름은 영문, 숫자, -, _ 로 64자까지 쓰고 -로 시작하지 않습니다." : "";
  const urlProblem = addressProblem(url);
  const ready = Boolean(name && url && !nameProblem && !urlProblem && engines.length);
  const reset = () => { setCommands(null); setResults(null); setProblem(""); };
  const fail = (reason: unknown) => setProblem(reason instanceof Error ? reason.message : String(reason));
  const preview = async () => {
    setBusy(true); setProblem(""); setResults(null);
    try { setCommands((await connections.api.previewAddServer(name, url.trim(), engines)).commands); } catch (reason) { fail(reason); } finally { setBusy(false); }
  };
  const run = async () => {
    setBusy(true); setProblem("");
    try {
      const { results: done } = await connections.api.addServer(name, url.trim(), engines);
      setResults(done);
      // Codex adds in a terminal tab the person sees (it signs in right there when the server asks).
      for (const result of done) if (result.terminal) connections.onStart({ kind: "terminal", terminalId: result.terminal.terminalId, label: result.terminal.label, message: result.message });
      onDone();
    } catch (reason) { fail(reason); } finally { setBusy(false); }
  };
  const signIn = async (provider: Provider) => {
    setProblem("");
    try { await connections.connect(provider, name); } catch (reason) { fail(reason); }
  };
  return <form className="conn-add" aria-label="MCP 주소로 추가" onSubmit={(event) => { event.preventDefault(); if (ready && !busy) void (commands ? run() : preview()); }}>
    <label className="conn-field">이름<input value={name} onChange={(event) => { setName(event.target.value.trim()); reset(); }} placeholder="예: notion" autoComplete="off" spellCheck={false} maxLength={64} /></label>
    {nameProblem ? <p className="conn-field-problem" role="alert">{nameProblem}</p> : null}
    <label className="conn-field">주소<input value={url} onChange={(event) => { setUrl(event.target.value); reset(); }} placeholder="https://…/mcp" autoComplete="off" spellCheck={false} inputMode="url" /></label>
    {urlProblem ? <p className="conn-field-problem" role="alert">{urlProblem}</p> : null}
    <fieldset className="conn-add-engines">
      <legend>넣을 엔진</legend>
      {ENGINES.map((provider) => {
        const here = installed.includes(provider);
        return <label key={provider} className="conn-pick"><input type="checkbox" disabled={!here} checked={engines.includes(provider)}
          onChange={(event) => { setEngines((current) => event.target.checked ? ENGINES.filter((entry) => entry === provider || current.includes(entry)) : current.filter((entry) => entry !== provider)); reset(); }} />
          {ENGINE_NAME[provider]}{here ? "" : " (이 컴퓨터에 없음)"}</label>;
      })}
    </fieldset>
    {engines.includes("gemini") ? <p className="conn-route-note conn-agy-own">{AGY_OWN_TOOLS}</p> : null}
    {commands ? <div className="conn-add-commands" aria-label="실행할 명령">
      <p className="conn-lead">아래 명령을 엔진마다 그대로 실행합니다. Codex는 터미널 탭에서 실행하고, 로그인이 필요한 서버면 바로 브라우저를 엽니다.</p>
      {commands.map((command) => <code key={command.provider} className="conn-command" data-provider={command.provider}>{command.command}</code>)}
    </div> : null}
    {problem ? <p className="notice notice-error compact" role="alert">{problem}</p> : null}
    {results ? <ul className="conn-add-results" aria-label="추가한 결과">
      {results.map((result) => <li key={result.provider} data-ok={result.ok ? "yes" : "no"}>
        <span className="conn-chip" data-tone={result.ok ? "ok" : "warn"}>{ENGINE_NAME[result.provider]}</span>
        <span>{result.message}</span>
        {result.ok && result.canSignIn && !result.terminal ? <button type="button" className="button small" onClick={() => void signIn(result.provider)}>{result.provider === "gemini" ? "agy에서 로그인" : "로그인"}</button> : null}
      </li>)}
    </ul> : null}
    <div className="conn-add-keys">
      {results ? <button type="button" className="button" onClick={() => { setName(""); setUrl(""); reset(); }}>다른 주소 추가</button>
        : commands ? <><button type="submit" className="button primary" disabled={!ready || busy} aria-busy={busy || undefined}>{busy ? "추가하는 중…" : "이대로 추가"}</button><button type="button" className="button" disabled={busy} onClick={reset}>고치기</button></>
        : <button type="submit" className="button primary" disabled={!ready || busy}>명령 보기</button>}
    </div>
  </form>;
}
