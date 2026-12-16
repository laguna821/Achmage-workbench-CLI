import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Tools whose every use needs a doory server (and, without one, offer only a sign-up that Workbench has no account
// for) are taken off the editor's rail. doory 0.2 added the Videos tool: clips are converted by the server's ffmpeg.

it("leaves out every tool that only works with a doory server, Videos included", () => {
  const registered = readFileSync("vendor/doory/src/editor/builtins/panels.tsx", "utf8");
  const host = readFileSync("apps/design/src/EditorHost.tsx", "utf8");
  const removed = JSON.parse(/for \(const id of (\[[^\]]*\])\) panels\.unregister\(id\)/.exec(host)?.[1] ?? "[]") as string[];
  expect(removed.sort()).toEqual(["brand", "elements", "templates", "videos"]);
  for (const id of removed) expect(registered).toContain(`registerPanel({ id: '${id}'`);
});
