// A disposable Windows runner, the installed native 0.5.7 window, and the real signed public feed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
const child = spawn(app, [], { env: { ...env, WORKBENCH_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}` }, stdio: "ignore" });
let browser: Browser | null = null;
try {
  const deadline = Date.now() + 90_000;
  let page: Page | undefined;
  while (!page) {
    assert.equal(child.exitCode, null, "The installed window closed before the test attached");
    assert.ok(Date.now() < deadline, "The installed WebView2 did not expose its gateway page");
    if (!browser) browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 1500 }).catch(() => null);
    page = browser?.contexts().flatMap(context => context.pages()).find(p => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()));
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
} finally {
  await browser?.close().catch(() => undefined);
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
