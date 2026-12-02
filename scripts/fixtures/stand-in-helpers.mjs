// The modules the stand-in engines import (`./x.mjs`, followed through their own imports), found by reading the files.
// The install and upgrade checks copy a stand-in engine out of this folder as an "installed" engine: a hand-kept list of
// its helpers was forgotten twice (0.5.2, 0.5.7 — the engines were then "not installed" on Windows and macOS).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RELATIVE = /(?:from\s+|import\s*\(\s*)"\.\/([A-Za-z0-9._-]+\.mjs)"/g;

export function standInHelpers(entries = ["fake-claude.mjs", "fake-codex.mjs"], dir = here) {
  const found = new Set();
  const queue = [...entries];
  while (queue.length) {
    const text = readFileSync(join(dir, queue.pop()), "utf8");
    for (const match of text.matchAll(RELATIVE)) {
      if (found.has(match[1]) || entries.includes(match[1])) continue;
      found.add(match[1]);
      queue.push(match[1]);
    }
  }
  return [...found].sort();
}
