import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { LIGHTPANDA_VERSION, LightpandaBrowser, LightpandaInstall, lightpandaBuild } from "./browse-lightpanda.ts";
import windowsBuild from "../../../packaging/lightpanda-windows.json" with { type: "json" };

// 0.6.4: Linux and macOS take the official Lightpanda 1.0.9 (was 1.0.2). There is no official Windows build:
// Windows x64 keeps Workbench's own port of 1.0.2 until that port is made again (third_party/lightpanda-windows).
it("Linux and macOS take the official 1.0.9 files, each checked against its own pinned hash", () => {
  expect(LIGHTPANDA_VERSION).toBe("1.0.9");
  const builds = ([["linux", "x64"], ["linux", "arm64"], ["darwin", "arm64"], ["darwin", "x64"]] as const).map(([platform, arch]) => lightpandaBuild(platform, arch)!);
  expect(builds.map((build) => build.name)).toEqual(["lightpanda-x86_64-linux", "lightpanda-aarch64-linux", "lightpanda-aarch64-macos", "lightpanda-x86_64-macos"]);
  for (const build of builds) expect(build.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(new Set(builds.map((build) => build.sha256)).size).toBe(4);
  // Windows on ARM runs the Linux file through WSL, as before.
  expect(lightpandaBuild("win32", "arm64")).toEqual(lightpandaBuild("linux", "arm64"));
});

it("Windows x64 keeps Workbench's own port and says which version it is", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-panda-pin-"));
  try {
    expect(new LightpandaInstall(root, windowsBuild).version).toBe("1.0.2+achmage.win.1");
    expect(new LightpandaInstall(root, null).version).toBe(LIGHTPANDA_VERSION);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("--version names the engine this computer runs, not the newest one Workbench knows", async () => {
  const official = new LightpandaBrowser("/no/such/lightpanda", 1000), port = new LightpandaBrowser("/no/such/lightpanda.exe", 1000, windowsBuild.version);
  try {
    expect(await official.command("s", ["--version"])).toBe("Lightpanda 1.0.9\n");
    expect(await port.command("s", ["--version"])).toBe("Lightpanda 1.0.2+achmage.win.1\n");
  } finally { await official.shutdown(); await port.shutdown(); }
});
