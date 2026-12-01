// Recall against a GENERATED corpus whose truth is known (search-corpus.ts): every planted needle is
// searched through the gateway's search (all pages of all groups, the real Rust worker) and compared
// with an exhaustive scan. A source the scan finds and the search does not must be explained by a
// rule of the needle (hidden folder, archived, a Fast Find word rule); anything else is a bug.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect } from "vitest";
import type { SearchPage } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { Pkm } from "./pkm.ts";
import { generateCorpus, ruleFor, scanCorpus, type Corpus } from "./search-corpus.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { put } from "./vault-fixture.ts";
import { itSearch, itWithSearch, withSearchReason } from "./search-worker-test.ts";

const corpus: Corpus = generateCorpus({ notes: 80, messages: 60, seed: 7 });
let dir = "", store: Store, manager: SessionManager, pkm: Pkm;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wb-search-recall-"));
  store = new Store(join(dir, "state.sqlite"));
  const bus = new EventBus();
  manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
  const works = new Map(corpus.works.map((entry) => [entry.id, manager.createWork({ title: entry.title, titleSource: "user" }).id]));
  let clock = Date.now() - 3_600_000;
  for (const entry of corpus.sessions) {
    const session = manager.createSession(works.get(entry.workId)!, { provider: "codex", purpose: entry.purpose });
    // The corpus's own ids, so the scan's keys are the search's keys.
    (entry as { id: string }).id = session.id;
    for (const message of entry.messages) {
      clock += 1000;
      manager.sink.upsertItem(session.id, message.kind === "user" ? { kind: "user", id: message.id, text: message.text, at: clock }
        : { kind: "assistant", id: message.id, text: message.text, streaming: false, at: clock });
    }
    if (entry.archived) manager.updateSession(session.id, { archived: true });
  }
  const vault = join(dir, "vault");
  put(vault, ".obsidian/app.json", "{}");
  put(vault, ".obsidian/plugins/notebook-navigator/data.json", JSON.stringify({ vaultProfile: "default", vaultProfiles: [{ id: "default", hiddenFolders: corpus.hiddenFolders }] }));
  for (const note of corpus.notes) put(vault, note.path, note.text);
  // An old long note whose word stands past the first 4,096 characters (the cache bound's head).
  put(vault, "60. 오래된/긴 노트.md", `${"오래된 문단입니다. ".repeat(800)}\n\n깊은곳의낱말 하나.\n`);
  pkm = new Pkm(store, bus, manager, { dataDir: dir });
  pkm.attachVault(vault);
  await manager.finder.useVault(pkm.vault, bus);
}, 60_000);

afterAll(async () => {
  await manager?.finder.close();
  pkm?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Every hit of a query: all group pages, and every page of every group. */
async function everything(query: string, archived = false) {
  const keys = new Set<string>();
  for (let offset = 0; ; offset += 100) {
    const page: SearchPage = await manager.search(query, { limit: 100, per: 20, offset, archived, legacy: false });
    for (const group of page.groups) {
      group.hits.forEach((hit) => keys.add(hit.key));
      for (let at = group.hits.length; at < group.total; at += 100) {
        (await manager.search(query, { group: group.key, limit: 100, offset: at, archived, legacy: false })).groups[0]?.hits.forEach((hit) => keys.add(hit.key));
      }
    }
    if (offset + 100 >= page.groupsTotal) return keys;
  }
}

describe("generated-corpus recall (Fast Find style)", () => {
  itSearch.each(corpus.needles.map((needle) => [needle.id, needle] as const))(withSearchReason("%s: everything the scan finds is found, or a rule says why not"), async (_id, needle) => {
    const truth = scanCorpus(corpus, needle);
    expect(truth.size, `the corpus plants ${needle.id}`).toBeGreaterThan(0);
    const found = await everything(needle.query);
    const unexplained = [...truth].filter((key) => !found.has(key) && !ruleFor(corpus, key, needle));
    expect(unexplained).toEqual([]);
    // Nothing found that the needle does not have (the search adds no noise for made-up words).
    if (!["mixed", "number-prefix", "case", "josa-typed"].includes(needle.id)) expect([...found].filter((key) => !truth.has(key) && !key.startsWith("session:") && !key.startsWith("work:"))).toEqual([]);
  }, 30_000);

  itWithSearch("an archived conversation is found with 보관 포함", async () => {
    const needle = corpus.needles.find((entry) => entry.id === "archived")!;
    const found = await everything(needle.query, true);
    expect([...scanCorpus(corpus, needle)].every((key) => found.has(key))).toBe(true);
  }, 30_000);

  itWithSearch("the cache bound takes no words out of search: an old long note, message and project document", async () => {
    const long = `${"오래된 문단입니다. ".repeat(800)}\n\n`;
    // A long project document (text kept as its revision file) and a long message.
    const work = manager.createWork({ title: "긴 문서", titleSource: "user" });
    mkdirSync(join(dir, "doc-work"), { recursive: true });
    const file = join(dir, "doc-work", "긴 보고서.md");
    writeFileSync(file, `# 보고서\n\n${long}문서끝의낱말 확인.\n`);
    manager.documents.track(work.id, join(dir, "doc-work"), file, "user", null, null);
    const session = manager.createSession(work.id, { provider: "codex", purpose: "긴 대화" });
    manager.sink.upsertItem(session.id, { kind: "assistant", id: "long-reply", text: `${long}메시지끝의낱말 확인.`, streaming: false, at: 1 });
    const words = ["깊은곳의낱말", "문서끝의낱말", "메시지끝의낱말"];
    for (const word of words) expect((await manager.search(word, { legacy: false })).total, word).toBe(1);
    // The idle upkeep's bound (search-index.ts boundCache) with a small total: every long body is cut.
    expect(store.search.boundCache({ totalChars: 1000, headChars: 4096 }).trimmed).toBeGreaterThanOrEqual(3);
    await manager.finder.projection.flush();
    for (const word of words) expect((await manager.search(word, { legacy: false })).total, word).toBe(1);
  }, 30_000);
});
