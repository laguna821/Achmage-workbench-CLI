import { useCallback, useEffect, useRef, useState } from "react";
import { MESSENGER_COMMAND_LABEL, MESSENGER_COMMAND_LINE, MOBILE_WORDS, type ChannelBot, type MessengerCommand, type MessengerCommandState, type SlackScopeCheck } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { featureError } from "./FeatureDialog.tsx";
import { messengerName, slackManifest } from "./PhoneMessengerSlack.tsx";
import { Segmented } from "./ui/Hig.tsx";
import { ScreenLinkSetting } from "../phone/ScreenLinkSetting.tsx";
import { SettingsGroup, SettingsRow } from "./SettingsSheet.tsx";

// 0.5.8 unit 51c — how much command a messenger has (전부 / 읽기와 세우기만 / 끔), and for Slack what the installed app
// still lacks for project channels and the pinned 지금 판, with the three steps to add it and 「다시 확인」. The owner's
// requirement: "설정 자체는 최대한 쉽고 정확해야지" — a new app made from Workbench's manifest has everything from the
// start; only an app made before 0.5.8 sees the steps. Slack's own screens are in English: their names are given as shown.

const LEVELS: MessengerCommand[] = ["all", "read_stop", "off"];
const COMMAND = "메신저 지휘";

/** What each missing optional scope gives, in plain words. */
const SCOPE_WORD: Record<string, string> = {
  "groups:write": "프로젝트마다 비공개 채널 만들기",
  "groups:write.invites": "그 채널에 나를 초대하기",
  "groups:history": "그 채널에 내가 쓴 글 읽기",
  "groups:read": "프로젝트 소식과 파일을 보낼 비공개 채널에 나와 봇만 있는지 확인하기",
  "pins:write": "지금 판을 DM에 고정하기",
};

export function MessengerCommand({ api, bot, copy, onReplaceToken }: { api: Api; bot: ChannelBot; copy(text: string): Promise<void>; onReplaceToken(): void }) {
  const [levels, setLevels] = useState<MessengerCommandState | null>(null), [error, setError] = useState(""), [said, setSaid] = useState("");
  useEffect(() => {
    let live = true;
    // A gateway without the route (an older one) or a failed read: the row shows 전부, said nowhere as an error.
    void api.request<MessengerCommandState>("GET", "/api/channels/command").then((next) => { if (live && next && typeof next === "object") setLevels(next); }).catch(() => undefined);
    return () => { live = false; };
  }, [api]);
  const level = levels?.[bot.kind] ?? "all";
  const choose = (next: MessengerCommand) => {
    if (next === level) return;
    setError(""); setSaid("");
    void api.request<MessengerCommandState>("POST", "/api/channels/command", { kind: bot.kind, level: next })
      .then((state) => { setLevels(state); setSaid(`${messengerName(bot.kind)}: ${MESSENGER_COMMAND_LABEL[next]}. ${MESSENGER_COMMAND_LINE[next]}`); })
      .catch((reason) => setError(featureError(reason)));
  };
  return <>
    <SettingsGroup><SettingsRow label={COMMAND} hint={`${MESSENGER_COMMAND_LINE[level]} 메신저 계정이 남의 손에 들어가면 이 수준만큼의 지휘권이 함께 넘어갑니다.`}
      control={<Segmented label={COMMAND} value={level} onChange={choose} options={LEVELS.map((value) => ({ value, label: MESSENGER_COMMAND_LABEL[value] }))} />} /></SettingsGroup>
    {/* 0.5.8 54c (review F8): the screen link, off by default (one setting for both messengers). */}
    <ScreenLinkSetting api={api} />
    {said ? <p className="pm-said" role="status">{said}</p> : null}
    {error ? <p className="notice notice-error" role="alert">{error}</p> : null}
    {bot.kind === "telegram" ? <p className="pm-hint" data-testid="telegram-topics">{MOBILE_WORDS.telegramTopics} 주제를 켤 수 없는 텔레그램이면 「프로젝트 이름」 머리말과 답장 사슬로 나눕니다. 할 일은 없습니다.</p>
      : <SlackScopes api={api} bot={bot} copy={copy} onReplaceToken={onReplaceToken} />}
  </>;
}

/**
 * An existing Slack app (made before 0.5.8) lacks the optional scopes: say exactly which, the three steps, and 「다시
 * 확인」. Whether Slack issues a new bot token on re-install is not known here: when the old one is refused after it, the
 * screen says so and opens the token step.
 */
export function SlackScopes({ api, bot, copy, onReplaceToken }: { api: Api; bot: ChannelBot; copy(text: string): Promise<void>; onReplaceToken(): void }) {
  const [check, setCheck] = useState<SlackScopeCheck | null>(null), [busy, setBusy] = useState(false), [said, setSaid] = useState("");
  const replace = useRef(onReplaceToken);
  replace.current = onReplaceToken;
  const read = useCallback(async (again: boolean) => {
    setBusy(true); setSaid("");
    try {
      const next = await api.request<SlackScopeCheck>("GET", `/api/channels/slack/bots/${encodeURIComponent(bot.id)}/scopes`);
      if (!next || typeof next !== "object" || !Array.isArray(next.missingOptional)) return;
      setCheck(next);
      if (again && next.read && !next.tokenRefused) setSaid(next.missingOptional.length || next.missingRequired.length ? `아직 빠져 있습니다: ${[...next.missingRequired, ...next.missingOptional].join(", ")}` : "됐습니다. 프로젝트 채널과 고정된 지금 판을 씁니다.");
      if (next.tokenRefused) replace.current();
    } catch (reason) { if (again) setSaid(featureError(reason)); }
    finally { setBusy(false); }
  }, [api, bot.id]);
  useEffect(() => { void read(false); }, [read]);
  if (!check) return busy ? <p className="pm-hint">Slack 앱의 권한을 확인하는 중…</p> : said ? <p className="pm-hint" role="status">{said}</p> : null;
  const again = <button type="button" className="button small" disabled={busy} onClick={() => void read(true)}>{busy ? "확인하는 중…" : "다시 확인"}</button>;
  if (check.tokenRefused) return <section className="pm-section" aria-label="Slack 앱 권한" data-testid="slack-scopes">
    <p className="notice notice-error" role="alert">Slack이 지금 봇 토큰을 받지 않습니다. 앱을 다시 설치하면서 토큰이 바뀌었을 수 있습니다. <b>OAuth &amp; Permissions</b>의 <b>Bot User OAuth Token</b>(xoxb-)을 다시 복사해 아래 [토큰 바꾸기]에 넣어 주세요.</p>
    <div className="feature-actions">{again}</div>
  </section>;
  if (!check.read) return <section className="pm-section" aria-label="Slack 앱 권한"><p className="pm-hint">Slack에 연결하지 못해 권한을 확인하지 못했습니다.</p><div className="feature-actions">{again}</div></section>;
  const missing = check.missingOptional;
  if (!missing.length && !check.missingRequired.length) return <section className="pm-section" aria-label="Slack 앱 권한" data-testid="slack-scopes">
    <p className="pm-hint">이 앱은 프로젝트마다 비공개 채널을 만들고 지금 판을 고정할 수 있습니다.{check.home ? " 홈 탭에 지금 판이 있습니다." : " 지금 판은 Slack에서 이 앱의 홈 탭을 한 번 열면 그곳에 보입니다."}</p>
    {said ? <p className="pm-said" role="status">{said}</p> : null}
  </section>;
  const name = bot.appName ?? bot.username;
  return <section className="pm-section" aria-label="Slack 앱 권한" data-testid="slack-scopes">
    <p>지금 앱으로도 그대로 씁니다(일감마다 DM 안의 스레드). 프로젝트마다 채널을 나누려면 앱에 이것이 더 필요합니다:</p>
    <ul className="pm-steps-list">{missing.map((scope) => <li key={scope}><code>{scope}</code> — {SCOPE_WORD[scope] ?? scope}</li>)}</ul>
    <ol className="pm-steps-list" data-testid="slack-steps">
      <li><button type="button" className="button small" onClick={() => void copy(slackManifest(name, "yaml")).then(() => setSaid("새 매니페스트를 복사했습니다.")).catch((reason) => setSaid(featureError(reason)))}>새 매니페스트 복사</button></li>
      <li>api.slack.com/apps에서 이 앱을 열고 왼쪽 <b>App Manifest</b>에서 원래 글을 지우고 붙여 넣은 뒤 <b>Save Changes</b>를 누릅니다.</li>
      <li>왼쪽 <b>Install App</b>에서 <b>Reinstall to Workspace</b> → <b>Allow</b>를 누릅니다.</li>
    </ol>
    <p className="pm-hint">다시 설치한 뒤 [다시 확인]을 누르면 됐는지 알려 드립니다. 토큰이 바뀌었으면 그것도 알려 드립니다.</p>
    <div className="feature-actions">{again}</div>
    {said ? <p className="pm-said" role="status">{said}</p> : null}
  </section>;
}
