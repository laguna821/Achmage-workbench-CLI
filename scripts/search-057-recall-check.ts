// Recall of the real search (gateway route /api/search, the one the palette uses, over the real Rust
// worker) against an exhaustive scan of a GENERATED corpus (apps/host/src/search-corpus.ts). Every
// planted needle: all pages of all groups, palette defaults (scope 전체, 보관 포함 off), then with
// 보관 포함; each miss with the rule that explains it, or "bug". Also: time to ready, what a partial
// (still-indexing) answer says, and how long an edited note / a sent request takes to be findable.
// Usage: WORKBENCH_SEARCH_WORKER_BIN=... node scripts/search-057-recall-check.ts <evidence dir> [notes] [messages] [--huge]
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { SearchPage, Session, Work } from "@workbench/contracts";
import { Store } from "../apps/host/src/store.ts";
import { put } from "../apps/host/src/vault-fixture.ts";
import { generateCorpus, ruleFor, scanCorpus, type Needle } from "../apps/host/src/search-corpus.ts";

const out = resolve(process.argv[2] ?? "search-057-recall"); mkdirSync(out, { recursive: true });
const args = process.argv.slice(3);
const numbers = args.filter((arg) => /^\d+$/.test(arg)).map(Number);
const corpus = generateCorpus({ notes: numbers[0] ?? 3000, messages: numbers[1] ?? 2000, huge: args.includes("--huge") });
const dir = mkdtempSync(join(tmpdir(), "wb-search-recall-")), vault = join(dir, "vault");
const now = Date.now();

// ── the corpus as Workbench data ─────────────────────────────────────────────────────────────
const store = new Store(join(dir, "state.sqlite"));
for (const entry of corpus.works) {
  const work: Work = { id: entry.id, title: entry.title, titleSource: "user", folderId: null, cwd: join(dir, "works", entry.id), cwdManaged: false,
    activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: now - 86_400_000, updatedAt: now - 86_400_000 };
  mkdirSync(work.cwd, { recursive: true }); store.saveWork(work);
}
let clock = now - 80_000_000;
for (const entry of corpus.sessions) {
  const session: Session = { id: entry.id, workId: entry.workId, provider: "codex", hostId: "fixture", nativeSessionId: null, purpose: entry.purpose,
    purposeSource: "user", model: null, effort: null, engineModel: null, engineEffort: null, preview: null, previewAt: null, status: "idle", activity: null,
    lastError: null, pinned: false, sort: 0, archivedAt: entry.archived ? now - 1000 : null, seenAt: now, unread: false, queued: [], access: null, context: null,
    createdAt: clock, updatedAt: clock };
  store.saveSession(session);
  for (const message of entry.messages) {
    clock += 1000;
    store.saveItem(entry.id, message.kind === "user" ? { kind: "user", id: message.id, text: message.text, at: clock }
      : { kind: "assistant", id: message.id, text: message.text, streaming: false, at: clock });
  }
}
put(vault, ".obsidian/app.json", "{}");
put(vault, ".obsidian/plugins/notebook-navigator/data.json", JSON.stringify({ vaultProfile: "default", vaultProfiles: [{ id: "default", hiddenFolders: corpus.hiddenFolders }] }));
for (const note of corpus.notes) put(vault, note.path, note.text);
store.setMeta("pkm.vault", vault);
store.setMeta("ui.prefs", JSON.stringify({ onboarding: "done", startScreen: "last" }));
store.close();
const corpusChars = corpus.notes.reduce((sum, note) => sum + note.text.length, 0) + corpus.sessions.reduce((sum, s) => sum + s.messages.reduce((n, m) => n + m.text.length, 0), 0);
console.log(`corpus: ${corpus.notes.length} notes, ${corpus.sessions.reduce((n, s) => n + s.messages.length, 0)} messages, ${corpusChars.toLocaleString()} characters`);

let child: ChildProcess | null = null;
const result: Record<string, unknown> = { corpus: { notes: corpus.notes.length, messages: corpus.sessions.reduce((n, s) => n + s.messages.length, 0), characters: corpusChars } };
try {
  const started = performance.now();
  child = spawn(process.execPath, ["apps/host/dist/host.mjs"], { env: { ...process.env, WORKBENCH_DATA_DIR: dir, WORKBENCH_WEB_DIR: resolve("apps/web/dist"),
    WORKBENCH_CODEX_BIN: resolve("scripts/fixtures/fake-codex.mjs"), WORKBENCH_CLAUDE_BIN: resolve("scripts/fixtures/fake-claude.mjs"), WORKBENCH_VAULT_SUGGEST: "" },
  stdio: ["ignore", "pipe", "pipe"] });
  child.stderr!.on("data", (data) => appendFileSync(join(out, "host.log"), data));
  const ready = await new Promise<{ url: string; token: string }>((done, fail) => {
    const timeout = setTimeout(() => fail(Error("gateway start timeout")), 120_000);
    child!.once("exit", (code) => { clearTimeout(timeout); fail(Error(`gateway exited: ${code}`)); });
    createInterface({ input: child!.stdout! }).on("line", (line) => { if (line.startsWith("WORKBENCH_READY ")) { clearTimeout(timeout); done(JSON.parse(line.slice(16))); } });
  });
  const gatewayMs = performance.now() - started;
  const api = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const response = await fetch(`${ready.url}${path}`, { ...init, headers: { authorization: `Bearer ${ready.token}`, "content-type": "application/json" } });
    if (!response.ok) throw Error(`${path}: ${response.status} ${await response.text()}`);
    return response.json() as Promise<T>;
  };
  const search = (query: string, extra: Record<string, string> = {}) => api<SearchPage>(`/api/search?${new URLSearchParams({ q: query, legacy: "0", ...extra })}`);

  // ── while the index fills: what a partial answer (the palette's) says ─────────────────────────
  const filling: { atMs: number; total: number; phase: string | undefined; indexed: number; of: number }[] = [];
  for (;;) {
    const page = await search("공통표식어", { partial: "1", limit: "8", per: "3" });
    filling.push({ atMs: Math.round(performance.now() - started), total: page.total, phase: page.progress?.phase, indexed: page.progress?.indexed ?? 0, of: page.progress?.total ?? 0 });
    if (page.progress?.phase !== "indexing") break;
    await new Promise((done) => setTimeout(done, 150));
  }
  await search("준비"); // strict: waits for the vault and the projection to settle
  const readyMs = performance.now() - started;
  result.startup = { gatewayReadyMs: Math.round(gatewayMs), indexSettledMs: Math.round(readyMs), filling };
  console.log(`gateway ${Math.round(gatewayMs)} ms, index settled ${Math.round(readyMs)} ms, ${filling.length} partial answers while filling`);

  // ── every needle: all hits of all groups and pages ───────────────────────────────────────────
  const collect = async (query: string, extra: Record<string, string>) => {
    const keys = new Set<string>();
    let total = 0, requests = 0;
    for (let offset = 0; ; offset += 100) {
      const page = await search(query, { ...extra, limit: "100", per: "20", offset: String(offset) }); requests += 1;
      total = page.total;
      for (const group of page.groups) {
        group.hits.forEach((hit) => keys.add(hit.key));
        for (let at = group.hits.length; at < group.total; at += 100) {
          const more = await search(query, { ...extra, group: group.key, limit: "100", offset: String(at) }); requests += 1;
          more.groups[0]?.hits.forEach((hit) => keys.add(hit.key));
        }
      }
      if (offset + 100 >= page.groupsTotal) break;
    }
    return { keys, total, requests };
  };
  const rows: Record<string, unknown>[] = [];
  for (const needle of corpus.needles as Needle[]) {
    const truth = scanCorpus(corpus, needle);
    const t0 = performance.now();
    const plain = await collect(needle.query, {});
    const ms = performance.now() - t0;
    const wide = await collect(needle.query, { archived: "1" });
    const missed = [...truth].filter((key) => !plain.keys.has(key)).map((key) => ({ key, rule: ruleFor(corpus, key, needle) }));
    const extra = [...plain.keys].filter((key) => !truth.has(key)).length;
    // The relevance style on the same needle (when the worker has it): it must keep all the fast style finds.
    const thorough = await collect(needle.query, { style: "relevance" });
    const relevanceOn = !(await search(needle.query, { style: "relevance", limit: "1" })).styleUnavailable;
    const relevance = relevanceOn ? {
      found: [...truth].filter((key) => thorough.keys.has(key)).length,
      lostVsFast: [...plain.keys].filter((key) => !thorough.keys.has(key)),
      recovered: [...truth].filter((key) => thorough.keys.has(key) && !plain.keys.has(key)).length,
      beyondTruth: [...thorough.keys].filter((key) => !truth.has(key)).length,
      unexplained: [...truth].filter((key) => !thorough.keys.has(key) && !ruleFor(corpus, key, needle, "relevance")),
    } : null;
    rows.push({ id: needle.id, query: needle.query, about: needle.about, truth: truth.size, found: [...truth].filter((key) => plain.keys.has(key)).length,
      foundArchived: [...truth].filter((key) => wide.keys.has(key)).length, total: plain.total, missed: missed.slice(0, 20), extra, ms: Math.round(ms),
      relevance: relevance && { ...relevance, lostVsFast: relevance.lostVsFast.slice(0, 20), unexplained: relevance.unexplained.slice(0, 20), lost: relevance.lostVsFast.length, unexplainedCount: relevance.unexplained.length } });
    const bugs = missed.filter((miss) => !miss.rule).length;
    const rBugs = relevance ? relevance.lostVsFast.length + relevance.unexplained.length : 0;
    console.log(`${bugs || rBugs ? "MISS" : "ok  "} ${needle.id.padEnd(22)} truth ${String(truth.size).padStart(5)} fast ${String(rows.at(-1)!.found).padStart(5)} (+보관 ${rows.at(-1)!.foundArchived}) unexplained ${bugs}`
      + (relevance ? ` | 꼼꼼히 ${String(relevance.found).padStart(5)} lost-vs-fast ${relevance.lostVsFast.length} recovered ${relevance.recovered} beyond-scan ${relevance.beyondTruth} unexplained ${relevance.unexplained.length}` : " | 꼼꼼히: worker has no relevance style"));
  }
  result.needles = rows;

  // ── freshness: an edited note, a sent request ────────────────────────────────────────────────
  const until = async (query: string) => {
    const t0 = performance.now();
    for (;;) {
      const page = await search(query, { partial: "1", limit: "8", per: "3" });
      if (page.total > 0) return Math.round(performance.now() - t0);
      if (performance.now() - t0 > 30_000) return null;
      await new Promise((done) => setTimeout(done, 25));
    }
  };
  appendFileSync(join(vault, corpus.notes[5]!.path), "\n\n갓바뀐메모표식\n");
  const noteMs = await until("갓바뀐메모표식");
  mkdirSync(join(dir, "fresh"), { recursive: true });
  const work = await api<Work>("/api/works", { method: "POST", body: JSON.stringify({ title: "새 대화 검사", cwd: join(dir, "fresh") }) });
  const session = await api<Session>(`/api/works/${work.id}/sessions`, { method: "POST", body: JSON.stringify({ provider: "codex", purpose: "새 대화" }) });
  await api(`/api/sessions/${session.id}/messages`, { method: "POST", body: JSON.stringify({ requestId: `recall-${Date.now()}`, text: "방금보낸요청표식 확인해 줘" }) });
  const messageMs = await until("방금보낸요청표식");
  result.freshness = { editedNoteMs: noteMs, sentRequestMs: messageMs };
  console.log(`freshness: edited note ${noteMs} ms, sent request ${messageMs} ms`);
} catch (error) {
  result.error = error instanceof Error ? error.stack : String(error);
  console.error(result.error);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await new Promise((done) => child!.once("exit", done)); }
  writeFileSync(join(out, "recall.json"), JSON.stringify(result, null, 2));
}
