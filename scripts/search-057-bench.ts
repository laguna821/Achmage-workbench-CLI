// Search 0.5.7 budgets on the 10k-note corpus of fast-find-bench (same generator): start-up (first 500,
// settled) and the gateway's search per KEYSTROKE (typed words, Korean composed syllable by syllable,
// read through contracts searchNeedle exactly as the palette does), per style.
// `--tree <dir>` runs another checkout's host sources (e.g. an export of the base commit) for an A/B.
// Usage: WORKBENCH_SEARCH_WORKER_BIN=... node scripts/search-057-bench.ts <evidence> [--tree <dir>] [--label <name>]
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { searchNeedle } from "@workbench/contracts";

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
const out = resolve(argv[0]!); mkdirSync(out, { recursive: true });
const tree = resolve(flag("--tree") ?? ".");
const label = flag("--label") ?? "this";
const { Store } = await import(join(tree, "apps/host/src/store.ts"));
const { Finder } = await import(join(tree, "apps/host/src/search.ts"));
const { VaultMirror } = await import(join(tree, "apps/host/src/vault.ts"));
const { EventBus } = await import(join(tree, "apps/host/src/bus.ts"));

const topics = ["data engineering", "project planning", "research methods", "education assessment", "software architecture", "annual report", "knowledge management", "design systems", "product analytics", "meeting notes"];
const percentile = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)] ?? 0;
const round = (n: number) => Math.round(n * 100) / 100;

/** What the field shows after each key: Latin letter by letter; Korean as an IME composes it. */
const SEQUENCES: Record<string, string[]> = {
  "data engineering": [..."data engineering"].map((_, n, all) => all.slice(0, n + 1).join("")),
  "assessment": [..."assessment"].map((_, n, all) => all.slice(0, n + 1).join("")),
  "채점 기준": ["ㅊ", "채", "챚", "채저", "채점", "채점 ", "채점 ㄱ", "채점 기", "채점 긴", "채점 기주", "채점 기준"],
  "연구 자료": ["ㅇ", "여", "연", "연ㄱ", "연구", "연구 ", "연구 ㅈ", "연구 자", "연구 잘", "연구 자료"],
};
const FIXED = ["data engineering", "alias9876", "자료707", "#교육", "채점 기준"];

const root = join(out, `notes-10k-${label}`); rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
const store = new Store(join(root, "cache.sqlite"));
const host = { works: () => new Map(), sessions: () => new Map(), folders: () => new Map(), artifact: () => null, proposals: () => [], items: () => [], hidden: () => false };
const finder = new Finder(store.search, host), bus = new EventBus();
const vault = join(root, "vault"); mkdirSync(join(vault, ".obsidian"), { recursive: true });
writeFileSync(join(vault, ".obsidian/app.json"), "{}");
for (let n = 0; n < 10_000; n++) {
  const topic = topics[n % topics.length]!;
  let text = `---\ntitle: ${topic} 자료${n}\naliases: [alias${n}]\ntags: [${n % 2 ? "연구" : "교육"}]\n"단계:": ${n % 3}\n---\n# ${topic}\n\n채점 기준과 연구 자료를 정리합니다.\n\n`;
  text += `${topic} source${n} evidence${n % 107} method${n % 31}. `.repeat(12);
  const remaining = 3000 - Buffer.byteLength(text);
  if (remaining > 0) text += "background context reference analysis ".repeat(Math.ceil(remaining / 38)).slice(0, remaining);
  writeFileSync(join(vault, `note-${n}.md`), text);
}
const mirror = new VaultMirror(() => {}, { debounceMs: 50 }); mirror.attach(vault);
const result: Record<string, unknown> = { label, tree };
try {
  const t0 = performance.now();
  await finder.useVault(mirror, bus);
  await finder.projection.ready();
  while (finder.projection.state().indexed < 500 && finder.projection.state().phase === "indexing") await nextTurn();
  const first500Ms = performance.now() - t0;
  await finder.projection.settled();
  const settledMs = performance.now() - t0;
  await finder.projection.service.warmUp();
  const features = typeof finder.projection.service.features === "function" ? [...await finder.projection.service.features()] : [];
  result.startup = { first500Ms: round(first500Ms), settledMs: round(settledMs), features };
  console.log(label, "startup", JSON.stringify(result.startup));

  const run = async (query: string, options: Record<string, unknown>) => { const at = performance.now(); const page = await finder.search(query, { legacy: false, partial: true, limit: 8, per: 3, ...options }); return { ms: performance.now() - at, total: page.total, style: page.style ?? "fast", unavailable: Boolean(page.styleUnavailable) }; };
  const styles = [{ name: "fast", options: {} }, { name: "relevance", options: { style: "relevance" } }];
  const fixed: unknown[] = [];
  for (const style of styles) for (const query of FIXED) {
    const ms: number[] = []; let last = { total: 0, style: "fast", unavailable: false };
    for (let i = 0; i < 18; i++) { const r = await run(query, style.options); if (i >= 2) ms.push(r.ms); last = r; }
    fixed.push({ style: style.name, query, total: last.total, answeredAs: last.style, unavailable: last.unavailable, p50Ms: round(percentile(ms, 0.5)), p95Ms: round(percentile(ms, 0.95)) });
  }
  result.fixed = fixed;
  const keystrokes: unknown[] = [];
  for (const style of styles) for (const [word, steps] of Object.entries(SEQUENCES)) {
    const ms: number[] = []; const totals: number[] = []; const native: number[] = [];
    for (let round_ = 0; round_ < 8; round_++) for (const text of steps) {
      const needle = searchNeedle(text);
      if (!needle.query) continue;
      const r = await run(needle.query, { ...style.options, typing: needle.typing });
      if (round_ >= 1) ms.push(r.ms);
      if (round_ === 1) totals.push(r.total);
      // The worker's own time for the same ranking (all candidates, no page details), when it has the fields.
      if (features.includes("typing") && round_ >= 1) {
        const n = await finder.projection.service.search(needle.query, { includeCandidates: true, limit: 0, ...(needle.typing ? { typing: true } : {}), ...(style.name === "relevance" ? { style: "relevance" } : {}) });
        native.push(n.elapsedUs / 1000);
      }
    }
    keystrokes.push({ style: style.name, word, keys: steps.length, p50Ms: round(percentile(ms, 0.5)), p95Ms: round(percentile(ms, 0.95)), maxMs: round(Math.max(...ms)),
      nativeP50Ms: native.length ? round(percentile(native, 0.5)) : null, nativeP95Ms: native.length ? round(percentile(native, 0.95)) : null, totalsPerKey: totals });
  }
  result.keystrokes = keystrokes;
  console.table(fixed); console.table(keystrokes);
  writeFileSync(join(out, `bench-${label}.json`), JSON.stringify(result, null, 2));
} finally { mirror.close(); await finder.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
