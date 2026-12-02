import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// The install and upgrade checks copy a stand-in engine out of scripts/fixtures as an "installed" engine. Every module it
// imports must travel with it: a hand-kept list was forgotten twice (0.5.2, 0.5.7), and the engines were then "not
// installed" on Windows and macOS. The list is derived from the imports; this pins that nothing is missed.
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const relative = (file: string) => [...readFileSync(join(fixtures, file), "utf8").matchAll(/(?:from\s+|import\s*\(\s*)"\.\/([A-Za-z0-9._-]+\.mjs)"/g)].map((match) => match[1]!);

describe("the stand-in engines travel with everything they import", () => {
  it.each(["fake-claude.mjs", "fake-codex.mjs"])("%s", async (entry) => {
    const { standInHelpers } = await import(pathToFileURL(join(fixtures, "stand-in-helpers.mjs")).href) as { standInHelpers: (entries?: string[]) => string[] };
    const carried = new Set(standInHelpers([entry]));
    const open = [entry];
    while (open.length) {
      for (const needed of relative(open.pop()!)) {
        expect(existsSync(join(fixtures, needed)), `${needed} exists`).toBe(true);
        expect(carried.has(needed), `${needed} is carried with ${entry}`).toBe(true);
        open.push(needed);
      }
    }
    expect(carried.size).toBeGreaterThan(1);
  });

  it("the two places that copy a stand-in use the derived list, not a hand-kept one", () => {
    expect(readFileSync(join(fixtures, "fake-npm-cli.mjs"), "utf8")).toContain("const HELPERS = standInHelpers();");
    const smoke = readFileSync(join(fixtures, "..", "setup-smoke.ts"), "utf8");
    expect(smoke).toContain("for (const helper of standInHelpers([fake]))");
    expect(smoke).not.toMatch(/\["png\.mjs", "sample-reply\.mjs"/);
  });
});
