import { useEffect, useRef, useState } from "react";
import type { ConnectionsView, PersonalAnswer, PersonalPicks, Provider } from "@workbench/contracts";
import { ENGINE_NAME, ENGINES } from "../connections.ts";
import "../styles/connections.css";

// 0.6.2 C: the one question about the person's own tools, asked once — a first-run step for a new install, a card on
// the first start after updating, a line at the top of 설정 › 연결 until it is answered. 예 is the default; 고르기
// opens the list with everything checked, by engine; 나중에 leaves everything off (설정 › 연결 can change it any time).

/** "achmage, lightpanda, Claude 계정 커넥터 3개, 훅 13개" — what was found, in one line (no middle dots, as the first run speaks). */
export function foundLine(view: ConnectionsView): string {
  const servers = view.found.servers;
  const parts: string[] = [];
  if (servers.length) parts.push(servers.length > 4 ? `${servers.slice(0, 4).join(", ")} 외 ${servers.length - 4}개` : servers.join(", "));
  if (view.found.connectors) parts.push(`Claude 계정 커넥터 ${view.found.connectors}개`);
  if (view.found.hooks) parts.push(`훅 ${view.found.hooks}개`);
  return `찾은 것: ${parts.join(", ")}`;
}

type Checks = { servers: Record<Provider, Set<string>>; hooks: Record<"claude" | "codex", boolean> };

/**
 * Claude keeps a claude.ai connector or a plugin's server: it cannot start with exactly the kept ones, so it starts with
 * its own loading minus every other name Workbench knows — a connector or plugin server that appears later loads until
 * the next check records it as off. Everything else in a 고르기 list is fail-closed (personal-tools.ts).
 */
export const claudeFailOpen = (kept: Iterable<string>) => [...kept].some((name) => name.startsWith("claude.ai ") || name.startsWith("plugin:"));
export const CLAUDE_FAIL_OPEN = "Claude에서 claude.ai 커넥터나 플러그인 서버를 고르면, 그 뒤 새로 생긴 커넥터와 플러그인 서버는 Workbench가 다시 확인해 끌 때까지 Claude에서 쓰일 수 있습니다.";

/** Under the 고르기 list: what is not checked stays off, new servers too; and where that is not so (Claude with connectors). */
export function pickNote(checks: Checks): string {
  return ["고르지 않은 것과 나중에 새로 생긴 서버는 쓰지 않습니다.", claudeFailOpen(checks.servers.claude) ? CLAUDE_FAIL_OPEN : "", "설정 › 연결에서 언제든 바꿉니다."].filter(Boolean).join(" ");
}

/** Everything the list shows, checked. */
function allChecked(view: ConnectionsView): Checks {
  const servers = Object.fromEntries(ENGINES.map((provider) => [provider, new Set(view.rows.filter((row) => row[provider]).map((row) => row.name))])) as Record<Provider, Set<string>>;
  return { servers, hooks: { claude: view.engines.claude.hooks > 0, codex: view.engines.codex.hooks > 0 } };
}

export function picksOf(checks: Checks): PersonalPicks {
  return {
    claude: { servers: [...checks.servers.claude], hooks: checks.hooks.claude },
    codex: { servers: [...checks.servers.codex], hooks: checks.hooks.codex },
    gemini: { servers: [...checks.servers.gemini] },
  };
}

/** 고르기: everything found, checked, grouped by engine and kind (servers, account connectors, hooks). */
export function PickList({ view, checks, onChange }: { view: ConnectionsView; checks: Checks; onChange(next: Checks): void }) {
  const flip = (provider: Provider, name: string) => {
    const next = new Set(checks.servers[provider]);
    if (next.has(name)) next.delete(name); else next.add(name);
    onChange({ ...checks, servers: { ...checks.servers, [provider]: next } });
  };
  const groups = ENGINES.map((provider) => {
    const servers = view.rows.filter((row) => row.kind === "server" && row[provider]);
    const connectors = view.rows.filter((row) => row.kind === "connector" && row[provider]);
    const hooks = provider === "gemini" ? 0 : view.engines[provider].hooks;
    return { provider, servers, connectors, hooks };
  }).filter((group) => group.servers.length || group.connectors.length || group.hooks);
  return <div className="conn-picks" role="group" aria-label="쓸 도구 고르기">
    {groups.map((group) => <fieldset key={group.provider} className="conn-pick-group">
      <legend>{ENGINE_NAME[group.provider]}{group.provider === "gemini" ? " (agy에게 넘기는 서버)" : ""}</legend>
      {group.servers.map((row) => <label key={row.name} className="conn-pick"><input type="checkbox" checked={checks.servers[group.provider].has(row.name)} onChange={() => flip(group.provider, row.name)} />{row.name}</label>)}
      {group.connectors.length ? <p className="conn-pick-kind">계정 커넥터</p> : null}
      {group.connectors.map((row) => <label key={row.name} className="conn-pick"><input type="checkbox" checked={checks.servers[group.provider].has(row.name)} onChange={() => flip(group.provider, row.name)} />{row.name.replace(/^claude\.ai /, "")}</label>)}
      {group.hooks && group.provider !== "gemini" && (group.servers.length || group.connectors.length) ? <p className="conn-pick-kind">훅</p> : null}
      {group.hooks && group.provider !== "gemini" ? <label className="conn-pick"><input type="checkbox" checked={checks.hooks[group.provider]} onChange={() => onChange({ ...checks, hooks: { ...checks.hooks, [group.provider]: !checks.hooks[group.provider as "claude" | "codex"] } })} />훅 {group.hooks}개</label> : null}
    </fieldset>)}
  </div>;
}

/** The question with its three keys (the card on the first start after updating, the line in 설정 › 연결). */
export function PersonalToolsQuestion({ view, onAnswer, autoFocus = false, headingLevel = 3 }: {
  view: ConnectionsView;
  onAnswer(answer: PersonalAnswer, picks?: PersonalPicks): Promise<void>;
  autoFocus?: boolean;
  headingLevel?: 2 | 3;
}) {
  const [picking, setPicking] = useState(false);
  const [checks, setChecks] = useState<Checks>(() => allChecked(view));
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState("");
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (autoFocus) yes.current?.focus({ preventScroll: true }); }, [autoFocus]);
  const answer = async (choice: PersonalAnswer, picks?: PersonalPicks) => {
    setBusy(true); setProblem("");
    try { await onAnswer(choice, picks); } catch (reason) { setProblem(reason instanceof Error ? reason.message : String(reason)); } finally { setBusy(false); }
  };
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return <section className="conn-question" aria-label="쓰던 도구">
    <Heading className="conn-question-title">이 컴퓨터에서 쓰던 도구를 찾았습니다</Heading>
    <p className="conn-question-found">{foundLine(view)}</p>
    <p className="conn-question-ask">Workbench에서도 쓸까요?</p>
    {picking ? <>
      <PickList view={view} checks={checks} onChange={setChecks} />
      <p className="conn-note">{pickNote(checks)}</p>
      <div className="conn-question-keys">
        <button type="button" className="button primary" disabled={busy} onClick={() => void answer("pick", picksOf(checks))}>이대로 쓰기</button>
        <button type="button" className="button" disabled={busy} onClick={() => setPicking(false)}>돌아가기</button>
      </div>
    </> : <div className="conn-question-keys">
      <button ref={yes} type="button" className="button primary" disabled={busy} onClick={() => void answer("yes")}>예</button>
      <button type="button" className="button" disabled={busy} onClick={() => { setChecks(allChecked(view)); setPicking(true); }}>고르기</button>
      <button type="button" className="button" disabled={busy} onClick={() => void answer("later")}>나중에</button>
    </div>}
    {problem ? <p className="notice notice-error compact" role="alert">{problem}</p> : null}
  </section>;
}

/** The first-run step's form: the same three answers as tiles (예 chosen), applied by the step's own 다음. */
export function PersonalToolsChoice({ view, value, onChange }: {
  view: ConnectionsView;
  value: { answer: PersonalAnswer; picks: PersonalPicks | null };
  onChange(next: { answer: PersonalAnswer; picks: PersonalPicks | null }): void;
}) {
  const [checks, setChecks] = useState<Checks>(() => allChecked(view));
  const tiles: { id: PersonalAnswer; label: string; hint: string }[] = [
    { id: "yes", label: "예, 모두 쓰기", hint: "찾은 서버, 커넥터, 훅을 모두 씁니다. Gemini에는 이 컴퓨터에서 실행하는 서버를 넘깁니다." },
    { id: "pick", label: "고르기", hint: "쓸 것만 고릅니다." },
    { id: "later", label: "나중에", hint: "지금은 쓰지 않습니다." },
  ];
  return <div className="conn-choice">
    <p className="onboarding-lead">{foundLine(view)}</p>
    <div className="onboarding-tiles three" role="radiogroup" aria-label="Workbench에서도 쓸까요?">
      {tiles.map((tile) => <button key={tile.id} type="button" role="radio" aria-checked={value.answer === tile.id} className={`onboarding-tile conn-tile${value.answer === tile.id ? " chosen" : ""}`}
        onClick={() => onChange({ answer: tile.id, picks: tile.id === "pick" ? picksOf(checks) : null })}>
        <span>{tile.label}</span><small>{tile.hint}</small>
      </button>)}
    </div>
    {value.answer === "pick" ? <PickList view={view} checks={checks} onChange={(next) => { setChecks(next); onChange({ answer: "pick", picks: picksOf(next) }); }} /> : null}
    {value.answer === "pick" && claudeFailOpen(checks.servers.claude) ? <p className="onboarding-note conn-fail-open">{CLAUDE_FAIL_OPEN}</p> : null}
    <p className="onboarding-note">이 컴퓨터의 Claude Code와 Codex에는 그대로 남습니다. 설정 › 연결에서 서버마다 언제든 바꿉니다.</p>
  </div>;
}
