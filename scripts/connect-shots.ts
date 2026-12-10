/// <reference lib="dom" />
// 0.6.2 C·D·E1·F in WebKitGTK (the engine the Linux app runs on), light, both finishes (클래식, HIG): the card on the
// first start after updating, the first-run question and its 고르기 list, 설정 › 연결 with mixed states, 새로 연결 and
// 「MCP 주소로 추가」, the key button's popup, and the sign-in card in a conversation. A real gateway (from source) drives
// the stand-in engines (fake-claude.mjs reports the person's servers from a fixture file, fake-codex.mjs its status,
// fake-agy.mjs is agy); every engine configuration is a temporary fixture — no real config is read.
// Usage (through ux/run-isolated.sh): node scripts/connect-shots.ts <outDir> [--web=<built web dir>] [--host=<host.mjs or
// apps/host/src/main.ts>] [--finish=classic|hig]

import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const outDir = resolve(args.find((arg) => !arg.startsWith("--")) ?? join(tmpdir(), "wb-connect-shots"));
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
const webDir = resolve(option("web") ?? "apps/web/dist");
const hostEntry = option("host") ?? "apps/host/src/main.ts";
const finishes = (option("finish") ? [option("finish")!] : ["classic", "hig"]) as ("classic" | "hig")[];
mkdirSync(outDir, { recursive: true });

const SERVERS = { achmage: { command: "achmage-mcp", args: ["serve"] }, lightpanda: { command: "lightpanda", args: ["mcp"] } };
const CLAUDE_MCP = [
  { name: "achmage", status: "connected", source: "user", transport: "stdio" },
  { name: "lightpanda", status: "failed", source: "user", error: "spawn lightpanda ENOENT", transport: "stdio" },
  { name: "claude.ai Notion", status: "needs-auth", source: "claudeai", transport: "connector" },
  { name: "claude.ai Google Drive", status: "connected", source: "claudeai", transport: "connector" },
  { name: "claude.ai Gmail", status: "connected", source: "claudeai", transport: "connector" },
];
const CODEX_STATUS = [{ name: "achmage", tools: 3 }, { name: "figma", authStatus: "notLoggedIn", remote: true }];
const HOOKS = { PreToolUse: [{ matcher: "Bash", hooks: Array.from({ length: 9 }, (_, index) => ({ type: "command", command: `guard-${index}` })) }], Stop: [{ hooks: Array.from({ length: 4 }, (_, index) => ({ type: "command", command: `note-${index}` })) }] };

const PRELUDE = `
window.__wb = window.__wb || {
  q(selector, text) { const all = [...document.querySelectorAll(selector)].filter((e) => e.getClientRects().length > 0); return text ? all.find((e) => e.textContent.includes(text)) : all[0]; },
  click(selector, text) { const e = this.q(selector, text); if (!e) return false; e.scrollIntoView({ block: "nearest" }); e.click(); return true; },
  button(scope, label) { const e = [...document.querySelectorAll(scope + " button")].find((b) => b.textContent.trim() === label && b.getClientRects().length); if (!e) return false; e.click(); return true; },
  type(selector, value) { const i = document.querySelector(selector); if (!i) return false; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, value); i.dispatchEvent(new Event("input", { bubbles: true })); return true; },
  blur() { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); return true; },
  has(selector, text) { return Boolean(this.q(selector, text)); },
};`;
type Step = { js?: string; wait?: string; press?: string; pause?: number };
type Screen = { name: string; steps: Step[]; settle?: number; viewport?: { width: number; height: number } };
const SETTINGS = "window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true }))";

function screens(token: string, sessionId: string): Screen[] {
  const send = `fetch('/api/sessions/${sessionId}/messages', { method: 'POST', headers: { authorization: 'Bearer ${token}', 'content-type': 'application/json' }, body: JSON.stringify({ requestId: 'shots-signin', text: '노션의 회의록을 찾아 정리해 줘 [[mcp-auth claude.ai Notion]]' }) })`;
  return [
    { name: "01-update-card", steps: [{ wait: "__wb.has('.feature-dialog[open] .conn-question')" }, { js: "__wb.blur()" }], settle: 700 },
    { name: "02-firstrun-question", steps: [
      { js: SETTINGS, wait: "__wb.has('.settings-dialog[open]')" },
      { js: "__wb.click('.settings-nav [data-section=general]')", wait: "__wb.has('.settings-pane[data-section=general]')" },
      { js: "__wb.button('.settings-dialog[open]', '다시 보기')", wait: "__wb.has('.onboarding-first')" },
      { js: "__wb.click('.onboarding-steps button', '쓰던 도구')", wait: "__wb.has('.conn-choice')" },
      { js: "__wb.blur()" },
    ], settle: 700 },
    { name: "03-pick-list", steps: [
      { js: "__wb.click('.conn-choice [role=radio]', '고르기')", wait: "__wb.has('.conn-picks')" },
      // Gemini keeps lightpanda off: one 꺼짐 in the list that follows.
      { js: "const group = [...document.querySelectorAll('.conn-pick-group')].find((f) => f.querySelector('legend').textContent.startsWith('Gemini')); const box = group && [...group.querySelectorAll('label')].find((l) => l.textContent.includes('lightpanda')); box && box.querySelector('input').click()" },
      { js: "__wb.blur()" },
    ], settle: 500 },
    { name: "04-connections", viewport: { width: 1280, height: 900 }, steps: [
      { js: "__wb.button('.onboarding-actions', '다음')", wait: "(document.querySelector('#onboarding-title') || {}).textContent?.includes('휴대폰')" },
      { press: "Escape", wait: "!__wb.has('.onboarding-first')" },
      { js: SETTINGS, wait: "__wb.has('.settings-dialog[open]')" },
      { js: "__wb.click('.settings-nav [data-section=connections]')", wait: "__wb.has('.conn-table')" },
      { wait: "document.querySelector('.conn-chip[data-state=failed]') && document.querySelector('.conn-chip[data-state=needsAuth]') && !document.querySelector('.conn-table .conn-chip[data-state=checking]')", pause: 300 },
      { js: "__wb.blur(); document.querySelector('.settings-group[aria-label=\"내 도구\"]').scrollIntoView({ block: 'start' })" },
    ], settle: 800 },
    { name: "05-connections-more", viewport: { width: 1280, height: 900 }, steps: [{ js: "const body = document.querySelector('.settings-body'); body.scrollTop = body.scrollHeight" }], settle: 600 },
    { name: "06-new-catalog", viewport: { width: 1280, height: 900 }, steps: [
      { js: "document.querySelector('.settings-body').scrollTop = 0; __wb.click('.conn-top button', '새로 연결')", wait: "__wb.has('.conn-catalog .conn-service[data-service=gmail] .conn-route')" },
      { js: "__wb.blur()" },
    ], settle: 700 },
    { name: "07-add-by-address", viewport: { width: 1280, height: 900 }, steps: [
      { js: "__wb.button('.conn-service-url', '주소로 추가')", wait: "__wb.has('.conn-add')" },
      { js: "__wb.type('.conn-add input[placeholder^=\"예\"]', 'notion')" },
      { js: "__wb.type('.conn-add input[inputmode=url]', 'https://mcp.notion.com/mcp')" },
      { js: "__wb.button('.conn-add', '명령 보기')", wait: "__wb.has('.conn-add-commands code')" },
      { js: "__wb.blur(); document.querySelector('.conn-add').scrollIntoView({ block: 'center' })" },
    ], settle: 600 },
    { name: "08-key-popup", steps: [
      { press: "Escape", wait: "!__wb.has('.settings-dialog[open]')" },
      { js: "__wb.click('.shell-keys')", wait: "__wb.has('.key-popup-body .key-needs')" },
    ], settle: 600 },
    { name: "09-signin-card", steps: [
      { press: "Escape", pause: 200 },
      { js: send, pause: 300 },
      // The conversation from 지금's list (its row opens it).
      { wait: `__wb.has('tr.now-row[data-session-id="${sessionId}"]')` },
      { js: `__wb.click('tr.now-row[data-session-id="${sessionId}"]')`, wait: "__wb.has('.work-view .signin-card')" },
      { js: "__wb.blur(); document.querySelector('.work-view .signin-card').scrollIntoView({ block: 'center' })" },
    ], settle: 900 },
  ];
}

async function run(finish: "classic" | "hig") {
  const temp = mkdtempSync(join(tmpdir(), `wb-connect-shots-${finish}-`));
  for (const dir of ["data", "claude", "codex", "work", "agy"]) mkdirSync(join(temp, dir));
  writeFileSync(join(temp, "claude", ".claude.json"), JSON.stringify({ mcpServers: SERVERS }));
  writeFileSync(join(temp, "claude", "settings.json"), JSON.stringify({ hooks: HOOKS }));
  writeFileSync(join(temp, "claude-mcp.json"), JSON.stringify(CLAUDE_MCP));
  writeFileSync(join(temp, "codex-status.json"), JSON.stringify(CODEX_STATUS));
  let child: ChildProcess | null = null;
  try {
    const ready = await new Promise<{ url: string; token: string }>((done, reject) => {
      child = spawn(process.execPath, [hostEntry], {
        env: {
          ...process.env, WORKBENCH_DATA_DIR: join(temp, "data"), WORKBENCH_WEB_DIR: webDir, WORKBENCH_HOST_ID: `connect-shots-${finish}`, WORKBENCH_HOST_LABEL: "연구실 PC",
          WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"), WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_AGY_BIN: resolve("scripts/fixtures/fake-agy.mjs"),
          WORKBENCH_SECRET_BIN: resolve("scripts/fixtures/fake-secret.mjs"), CLAUDE_CONFIG_DIR: join(temp, "claude"), CODEX_HOME: join(temp, "codex"),
          FAKE_CLAUDE_MCP_FILE: join(temp, "claude-mcp.json"), FAKE_CODEX_MCP_SERVERS: "achmage,figma", FAKE_CODEX_MCP_HTTP: "figma", FAKE_CODEX_MCP_STATUS_FILE: join(temp, "codex-status.json"),
          FAKE_AGY_STATE: join(temp, "agy"),
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      child.once("exit", (code) => reject(new Error(`gateway exited (${code})`)));
      createInterface({ input: child.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) done(JSON.parse(line.slice(16))); });
    });
    const api = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const response = await fetch(`${ready.url}${path}`, { method, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return (await response.json()) as T;
    };
    // An install that already did the first run (the card on the first start after updating), light, this finish.
    const prefs = (await api<{ prefs: Record<string, unknown> }>("GET", "/api/snapshot")).prefs;
    await api("PUT", "/api/prefs", { prefs: { ...prefs, onboarding: "done", startScreen: "home", theme: "light", finish, sidebar: true } });
    await api("POST", "/api/providers/gemini/settings", { googleOptIn: true });
    const work = await api<{ id: string }>("POST", "/api/works", { title: "강의 자료", folderId: null, cwd: join(temp, "work") });
    const session = await api<{ id: string }>("POST", `/api/works/${work.id}/sessions`, { provider: "claude", purpose: "회의록 정리", access: "full" });
    const scenarioDir = join(temp, "out");
    mkdirSync(scenarioDir);
    const scenario = join(temp, "scenario.json");
    writeFileSync(scenario, JSON.stringify({
      url: `${ready.url}/?token=${ready.token}`, token: ready.token, base: ready.url, outDir: scenarioDir, viewport: { width: 1280, height: 860 }, themes: ["light"], prelude: PRELUDE,
      appReady: "__wb.has('.work-view, .start-view, .archive-view, .pkm-center, .document-view, .project-view, .feature-dialog[open]')", screens: screens(ready.token, session.id), invariants: {},
    }), { mode: 0o600 });
    const code = await new Promise<number | null>((done) => { const py = spawn("python3", ["scripts/webkit-design-shots.py", scenario], { stdio: "inherit" }); py.once("exit", done); });
    for (const screen of screens(ready.token, session.id)) {
      for (const suffix of ["", "-failure"]) {
        const file = join(scenarioDir, `webkit-light-${screen.name}${suffix}.png`);
        if (existsSync(file)) copyFileSync(file, join(outDir, `${finish}-${screen.name}${suffix}.png`));
      }
    }
    return code;
  } finally {
    const gateway = child as ChildProcess | null;
    if (gateway && gateway.exitCode === null) await new Promise<void>((done) => { gateway.once("exit", () => done()); gateway.kill("SIGTERM"); });
    rmSync(temp, { recursive: true, force: true });
  }
}

let failed = 0;
for (const finish of finishes) if ((await run(finish)) !== 0) failed++;
console.log(`${finishes.length - failed}/${finishes.length} finishes captured → ${outDir}`);
process.exit(failed ? 1 : 0);
