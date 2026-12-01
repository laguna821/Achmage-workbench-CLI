// 0.5.7: search as you type and the search style through the gateway, against the worker binary the
// test is given. An older worker (no "typing"/"relevance" in its status) must never receive the new
// request fields (it refuses unknown fields): typing falls back to leaving out an open last syllable,
// and the relevance style answers in the Fast Find style with `styleUnavailable`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventBus } from "./bus.ts";
import { Pkm } from "./pkm.ts";
import { typingFallback } from "./search-text.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { put } from "./vault-fixture.ts";
import { scanVault } from "./vault.ts";
import { itWithSearch } from "./search-worker-test.ts";

describe("typing fallback for a worker without the typing feature", () => {
  it.each([
    ["검새", "검"], ["검색", "검색"], ["가", "가"], ["강으", "강"], ["강의", "강"], ["lec", "lec"], ["수업 자료", "수업 자"], ["AI교", "AI교"], ["", ""],
  ])("%j → %j", (query, expected) => expect(typingFallback(query)).toBe(expected));
});

let dir = "", manager: SessionManager, pkm: Pkm, features = new Set<string>();
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wb-search-typing-"));
  const store = new Store(join(dir, "state.sqlite"));
  const bus = new EventBus();
  manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
  const vault = join(dir, "vault");
  put(vault, ".obsidian/app.json", "{}");
  put(vault, "검색 기록.md", "# 검색 기록\n도서관 검색 방법.");
  put(vault, "검토 회의.md", "# 검토 회의\n초안 검토.");
  put(vault, "생물.md", "The photosynthesis unit starts next week. evaluation evaluation evaluation.");
  put(vault, "평가.md", "# evaluation\nonce.");
  pkm = new Pkm(store, bus, manager, { dataDir: dir });
  pkm.attachVault(vault);
  if (process.env.WORKBENCH_SEARCH_WORKER_BIN || process.env.WORKBENCH_APP_BIN) {
    await manager.finder.useVault(pkm.vault, bus);
    features = await manager.finder.projection.service.features();
  }
}, 60_000);
afterAll(async () => { await manager?.finder.close(); pkm?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("typing and style through the gateway", () => {
  itWithSearch("a syllable still being typed keeps results (검새 on the way to 검색)", async () => {
    const page = await manager.search("검새", { typing: true, legacy: false });
    expect(page.total).toBeGreaterThan(0);
    expect(page.groups.flatMap((group) => group.hits).some((hit) => hit.title === "검색 기록")).toBe(true);
    // Without typing, 검새 is a finished word: nothing has it.
    expect((await manager.search("검새", { legacy: false })).total).toBe(0);
  });

  itWithSearch("the relevance style: the new worker orders by relevance, an older one says it is not there yet", async () => {
    const fast = await manager.search("evaluation", { legacy: false });
    const relevance = await manager.search("evaluation", { legacy: false, style: "relevance" });
    if (features.has("relevance")) {
      expect(relevance.style).toBe("relevance");
      expect(relevance.styleUnavailable).toBeUndefined();
    } else {
      expect(relevance.style).toBe("fast");
      expect(relevance.styleUnavailable).toBe(true);
      expect(relevance.total).toBe(fast.total);
    }
    expect(fast.style).toBe("fast");
  });

  itWithSearch("workbench-find takes --style and says what it did", async () => {
    const work = manager.createWork({ title: "찾기", titleSource: "user" });
    const session = manager.createSession(work.id, { provider: "codex", purpose: "대화" });
    const out = await manager.finder.find(["--all", "--style=relevance", "evaluation"], { sessionId: session.id });
    expect(out.code).toBe(0);
    expect(out.stdout.split("\n")[0]).toContain(features.has("relevance") ? "꼼꼼히 찾기(관련도순)" : "꼼꼼히 찾기는 업데이트 뒤에");
    expect((await manager.finder.find(["--help"], { sessionId: null })).stdout).toContain("--style=relevance");
  });
});

describe("a vault larger than the walk's bound is said, not silently partial", () => {
  it("the walk reports where it stopped", () => {
    const root = join(dir, "big-vault");
    for (let n = 0; n < 12; n++) put(root, `노트 ${n}.md`, "본문");
    expect(scanVault(root, null, 5).capped).toBe(5);
    expect(scanVault(root, null).capped).toBeUndefined();
  });
  itWithSearch("a search page carries the bound when the vault was cut", async () => {
    expect((await manager.search("검토", { legacy: false })).vaultCapped).toBeUndefined();
    (pkm.vault.current as { capped?: number }).capped = 60_000;
    expect((await manager.search("검토", { legacy: false })).vaultCapped).toBe(60_000);
    expect((await manager.search("검토", { legacy: false, scope: "session" })).vaultCapped).toBeUndefined();
    delete (pkm.vault.current as { capped?: number }).capped;
  });
});
