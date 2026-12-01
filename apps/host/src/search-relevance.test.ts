// 0.5.7, the relevance style ("꼼꼼히 찾기") through the gateway and the real worker: a table of small
// corpora with the expected order in BOTH styles, and why. Needs a worker that announces "relevance"
// (ux/tools/workbench-search-worker-057 or a rebuilt app); with an older one the cases are skipped with the reason.
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect } from "vitest";
import type { SearchStyle } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { Pkm } from "./pkm.ts";
import { SearchService } from "./search-service.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { put } from "./vault-fixture.ts";
import { itSearch, NO_SEARCH_WORKER } from "./search-worker-test.ts";

const DAY = 86_400;
const now = Date.now() / 1000;
type Note = { path: string; text: string; daysOld?: number };
type Case = { name: string; why: string; notes: Note[]; query: string; fast: string[]; relevance: string[] };

const CASES: Case[] = [
  { name: "title before body", why: "both styles: a title match outweighs repeated body mentions (tier 1 / title weight 10 vs body 1)",
    notes: [{ path: "채점 기준.md", text: "기준표 정리" }, { path: "회의.md", text: "채점 기준 채점 기준 채점 기준을 다시 봅니다" }],
    query: "채점 기준", fast: ["채점 기준", "회의"], relevance: ["채점 기준", "회의"] },
  { name: "term frequency over date", why: "fast: same tier, no frequency → the newer first; relevance: three mentions outrank one (BM25 tf) even against a newer date",
    notes: [{ path: "많이.md", text: "evaluation of the essay, evaluation of the draft, evaluation again", daysOld: 30 }, { path: "한번.md", text: "one evaluation of the essay and the draft today", daysOld: 0 }],
    query: "evaluation", fast: ["한번", "많이"], relevance: ["많이", "한번"] },
  { name: "partial matches last", why: "a note with only one of the two words (in its title) comes after notes with both, in both styles",
    notes: [{ path: "rubric.md", text: "nothing else" }, { path: "plain.md", text: "the rubric for the essay" }],
    query: "rubric essay", fast: ["plain", "rubric"], relevance: ["plain", "rubric"] },
  { name: "a typo in the body", why: "fast: typos only in titles and headings; relevance: small body typos too",
    notes: [{ path: "생물.md", text: "The photosynthesis unit starts next week." }, { path: "기타.md", text: "unrelated" }],
    query: "photosynthsis", fast: [], relevance: ["생물"] },
  { name: "beginning of a short body word", why: "fast: one word of three letters matches only itself; relevance: beginnings from two letters",
    notes: [{ path: "강의.md", text: "lecture planning" }, { path: "기타.md", text: "unrelated" }],
    query: "lec", fast: [], relevance: ["강의"] },
  { name: "Korean as before", why: "조사 and compound middles follow the same Korean rules in both styles",
    notes: [{ path: "a.md", text: "이번 주는 탐구학습을 합니다" }, { path: "b.md", text: "융합교육과정개편 회의" }, { path: "c.md", text: "다른 이야기" }],
    query: "탐구학습", fast: ["a"], relevance: ["a"] },
];

const dirs: string[] = [], closers: (() => Promise<void> | void)[] = [];
afterAll(async () => { for (const close of closers.splice(0)) await close(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function corpus(notes: Note[]) {
  const dir = mkdtempSync(join(tmpdir(), "wb-search-relevance-")); dirs.push(dir);
  const store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
  const vault = join(dir, "vault");
  put(vault, ".obsidian/app.json", "{}");
  for (const note of notes) {
    put(vault, note.path, note.text);
    const at = now - (note.daysOld ?? 1) * DAY;
    utimesSync(join(vault, note.path), at, at);
  }
  const pkm = new Pkm(store, bus, manager, { dataDir: dir });
  pkm.attachVault(vault);
  await manager.finder.useVault(pkm.vault, bus);
  closers.push(async () => { await manager.finder.close(); pkm.close(); });
  return manager;
}

const relevanceWorker = NO_SEARCH_WORKER ? false : await (async () => {
  const service = new SearchService();
  try { return (await service.features()).has("relevance"); } catch { return false; } finally { await service.close(); }
})();
const name = (text: string) => relevanceWorker ? text : `${text} [skipped: this worker has no relevance style]`;

describe("relevance style ranking table (real worker)", () => {
  (relevanceWorker ? itSearch : itSearch.skip).each(CASES.map((entry) => [entry.name, entry] as const))(name("%s"), async (_name, entry) => {
    const manager = await corpus(entry.notes);
    const order = async (style: SearchStyle) => {
      const page = await manager.search(entry.query, { legacy: false, scope: "vault", style, limit: 100, per: 20 });
      if (style === "relevance") expect(page.style).toBe("relevance");
      return page.groups.flatMap((group) => group.hits).map((hit) => hit.title);
    };
    expect(await order("fast"), `fast: ${entry.why}`).toEqual(entry.fast);
    expect(await order("relevance"), `relevance: ${entry.why}`).toEqual(entry.relevance);
  }, 30_000);
});
