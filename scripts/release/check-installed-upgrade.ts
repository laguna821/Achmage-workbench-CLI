// The buttons are pressed in the released Tauri window. The gateway is read only here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { AppUpdateStatus } from "@workbench/contracts";
assert.equal(process.platform, "win32");
assert.equal(process.env.GITHUB_ACTIONS, "true");
const tag = process.argv[2] ?? "";
assert.match(tag, /^v\d+\.\d+\.\d+$/);
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith("WORKBENCH_") || key === "GH_TOKEN" || key === "GITHUB_TOKEN") delete env[key];
const root = mkdtempSync(join(tmpdir(), "wb-installed-update-"));
const data = join(root, "profile"), output = resolve("installed-update-proof");
mkdirSync(output, { recursive: true });
mkdirSync(join(data, "updates"), { recursive: true });
// Keep the daily timer from finding the update before the person presses the button.
writeFileSync(join(data, "updates", "settings.json"), JSON.stringify({ autoCheck: false }));
const app = join(env.LOCALAPPDATA!, "Achmage Workbench", "achmage-workbench.exe");
const child = spawn(app, [], { env: { ...env, WORKBENCH_DATA_DIR: data, WORKBENCH_HOST_MODE: "shell", WORKBENCH_PORT: "0",
  WORKBENCH_IEUM_BOOTSTRAP: "0", WEBVIEW2_USER_DATA_FOLDER: join(root, "webview"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--force-renderer-accessibility" }, stdio: "ignore" });
async function waitFile(file: string, ms: number) {
  const until = Date.now() + ms;
  while (!existsSync(file)) {
    assert.ok(Date.now() < until, "Timed out waiting for " + file.split(/[\\/]/).at(-1));
    await delay(250);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}
async function click(action: "check" | "install") {
  assert.ok(child.pid);
  const script = resolve("scripts/release/press-installed-update.ps1");
  const driver = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-File", script, "-WindowPid", String(child.pid), "-Action", action, "-Evidence", output],
    { env, stdio: "inherit" });
  const code = await new Promise<number | null>((done, fail) => { driver.once("error", fail); driver.once("exit", done); });
  assert.equal(code, 0, "Windows accessibility action " + action);
}
try {
  const ready = await waitFile(join(data, "host.lock", "ready.json"), 90_000);
  const origin = new URL(ready.url);
  assert.equal(origin.protocol, "http:"); assert.equal(origin.hostname, "127.0.0.1");
  const status = async () => {
    const result = await fetch(new URL("/api/host/app-update", origin), { headers: { authorization: "Bearer " + ready.token }, signal: AbortSignal.timeout(5000) });
    assert.equal(result.status, 200);
    return await result.json() as AppUpdateStatus;
  };
  const initial = await status();
  assert.equal(initial.installed, "0.5.7"); assert.equal(initial.kind, "nsis"); assert.equal(initial.state, "idle");
  await click("check");
  const deadline = Date.now() + 60_000;
  let observed = await status();
  while (["idle", "checking"].includes(observed.state) && Date.now() < deadline) { await delay(250); observed = await status(); }
  assert.equal(observed.state, "available", observed.message ?? "No available update after the button press");
  assert.ok(observed.available);
  assert.equal("v" + observed.available.version, tag);
  await click("install");
  const result = await waitFile(join(data, "updates", "result.json"), 7 * 60_000);
  assert.equal(result.ok, true, result.message); assert.equal(result.from, "0.5.7"); assert.equal("v" + result.version, tag);
  writeFileSync(join(output, "result.json"), JSON.stringify({ renderer: "installed Tauri WebView2", driver: "Windows UI Automation",
    checked: observed.available.version, installed: result.version, from: result.from }));
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
}
