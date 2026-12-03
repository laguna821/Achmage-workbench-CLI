// A disposable Windows runner, the installed native 0.5.7 window, and the real signed public feed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page } from "playwright-core";
import { clickUpdate, openUpdateSettings } from "./installed-update-window.ts";

assert.equal(process.platform, "win32");
assert.equal(process.env.GITHUB_ACTIONS, "true");
const tag = process.argv[2] ?? "";
assert.match(tag, /^v\d+\.\d+\.\d+$/);
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith("WORKBENCH_") || key === "GH_TOKEN" || key === "GITHUB_TOKEN") delete env[key];
const app = join(env.LOCALAPPDATA!, "Achmage Workbench", "achmage-workbench.exe");
const root = mkdtempSync(join(tmpdir(), "wb-installed-update-"));
const data = join(root, "profile"), output = "installed-update-proof";
mkdirSync(output, { recursive: true });
// Exercise the user's manual check even if a cold WebView2 takes longer than the daily-check timer.
mkdirSync(join(data, "updates"), { recursive: true });
writeFileSync(join(data, "updates", "settings.json"), JSON.stringify({ autoCheck: false }));
const socket = createServer().listen(0, "127.0.0.1");
await new Promise<void>((resolve, reject) => { socket.once("listening", resolve); socket.once("error", reject); });
const address = socket.address();
assert.ok(address && typeof address !== "string");
await new Promise<void>(resolve => socket.close(() => resolve()));
const port = address.port;
const child = spawn(app, [], { env: { ...env, WORKBENCH_DATA_DIR: data, WORKBENCH_HOST_MODE: "shell", WORKBENCH_PORT: "0", WORKBENCH_IEUM_BOOTSTRAP: "0",
  WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}` }, stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
child.stderr.on("data", bytes => { stderr = (stderr + bytes).slice(-12000); });
const endpoint = `http://127.0.0.1:${port}`;
const origin = (url: string) => { try { return new URL(url).origin; } catch { return "unknown"; } };
let browser: Browser | null = null;
let page: Page | undefined;
let cdpListening = false;
try {
  const deadline = Date.now() + 90_000;
  while (!page) {
    assert.equal(child.exitCode, null, "The installed window closed before the test attached");
    assert.ok(Date.now() < deadline, "The installed WebView2 did not expose its gateway page");
    if (!cdpListening) cdpListening = await fetch(endpoint + "/json/version", { signal: AbortSignal.timeout(1000) }).then(reply => reply.ok).catch(() => false);
    if (cdpListening && !browser) browser = await chromium.connectOverCDP(endpoint, { timeout: 15000 }).catch(() => null);
    page = browser?.contexts().flatMap(context => context.pages()).find(p => /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin(p.url())));
    if (!page) await delay(150);
  }
  const row = await openUpdateSettings(page);
  assert.match(await row.innerText(), /버전 0\.5\.7/);
  await row.screenshot({ path: join(output, "01-installed-version.png") });
  const status = await clickUpdate(page, row, "업데이트 확인", "check");
  assert.equal(status.installed, "0.5.7");
  assert.equal(status.kind, "nsis");
  assert.equal(status.state, "available", status.message ?? "Expected an available update");
  assert.equal("v" + status.available?.version, tag);
  await row.getByText(new RegExp(status.available!.version.replaceAll(".", "\\."))).waitFor();
  await row.screenshot({ path: join(output, "02-available.png") });
  const installing = await clickUpdate(page, row, "업데이트", "install");
  assert.ok(["downloading", "verifying", "installing"].includes(installing.state), installing.state);
  const until = Date.now() + 7 * 60_000;
  const receipt = join(data, "updates", "result.json");
  while (!existsSync(receipt)) {
    assert.ok(Date.now() < until, "Timed out waiting for the released installer's helper receipt");
    await delay(750);
  }
  const result = JSON.parse(readFileSync(receipt, "utf8"));
  assert.equal(result.ok, true);
  assert.equal(result.from, "0.5.7");
  assert.equal("v" + result.version, tag);
  writeFileSync(join(output, "result.json"), JSON.stringify({ renderer: "installed Tauri WebView2", checked: status.available?.version, installed: result.version, from: result.from }));
} catch (error) {
  const targets = await fetch(endpoint + "/json/list", { signal: AbortSignal.timeout(1500) }).then(reply => reply.json()).catch(() => null);
  let topTitle = "";
  if (child.pid) try { topTitle = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue).MainWindowTitle`], { encoding: "utf8" }).trim(); } catch { /* Process may already have exited. */ }
  // The gateway connection record and CDP page URLs can contain login tickets. Record only origins and presence.
  const status = { nativeTitle: topTitle, running: child.exitCode === null, profileReady: existsSync(join(data, "host.lock", "ready.json")),
    webviewData: existsSync(join(root, "webview")), cdpListening, cdpConnected: Boolean(browser),
    origins: browser?.contexts().flatMap(c => c.pages().map(p => origin(p.url()))), targets: Array.isArray(targets) ? targets.map(t => ({ type: t.type, origin: origin(t.url) })) : null,
    startupCodes: stderr.match(/\b(?:ENOENT|EACCES|EPERM|EADDRINUSE|MODULE_NOT_FOUND|ERR_[A-Z_]+)\b/g) ?? [] };
  writeFileSync(join(output, "window-diagnostics.json"), JSON.stringify(status));
  if (page) await page.screenshot({path: join(output, "failed-installed-window.png"), timeout: 2500}).catch(() => undefined);
  console.error(JSON.stringify(status));
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
