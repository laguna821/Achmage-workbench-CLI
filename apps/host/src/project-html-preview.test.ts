import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ProjectHtmlPreviews } from "./project-html-preview.ts";

it("serves visible sibling assets only in the selected deck directory and retires the old origin", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "wb-project-deck-"));
  const previews = new ProjectHtmlPreviews();
  const root = join(tmp, "project"), deck = join(root, "발표");
  let allowed = true;
  const read = () => allowed;
  try {
    await mkdir(deck, { recursive: true });
    await writeFile(join(deck, "index.html"), "<h1>1</h1>");
    await writeFile(join(deck, "근거 표.json"), '{"slide":1}');
    await writeFile(join(deck, ".dot.json"), "{}");
    await writeFile(join(root, "other.html"), "<h1>other</h1>");
    await symlink(join(root, "other.html"), join(deck, "linked.html"));
    const url = await previews.open("a", root, "발표/index.html", read);
    const response = await fetch(url);
    expect(response.headers.get("content-security-policy")).toContain("sandbox allow-scripts;");
    expect(response.headers.get("access-control-allow-origin")).toBe("null");
    expect(await response.text()).toBe("<h1>1</h1>");
    expect(response.headers.get("content-security-policy")).toContain("worker-src 'none'");
    expect(await (await fetch(new URL("근거 표.json", url))).json()).toEqual({ slide: 1 });
    for (const file of [".dot.json", "linked.html", "../other.html", "unknown.txt"]) expect((await fetch(new URL(file, url))).status).toBe(404);
    expect((await fetch(url, { method: "POST" })).status).toBe(404);
    expect(previews.owns("b", url)).toBe(false);
    await expect(previews.open("a", root, "발표/linked.html", read)).rejects.toThrow();
    await expect(previews.open("a", root, "../outside.html", read)).rejects.toThrow();
    expect(await previews.open("a", root, "발표/index.html", read)).toBe(url);
    const next = await previews.open("a", root, "other.html", read);
    expect(previews.owns("a", next)).toBe(true);
    allowed = false;
    expect((await fetch(next)).status).toBe(404);
    expect(previews.owns("a", next)).toBe(false);
    expect(previews.owns("a", url)).toBe(false);
  } finally { previews.shutdown(); await rm(tmp, { recursive: true, force: true }); }
});
