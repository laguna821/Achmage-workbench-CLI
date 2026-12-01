import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessMode, GrantHold, Provider, RequestActor, Session, TranscriptItem, Work } from "@workbench/contracts";
import { ClaudeAdapter } from "../providers/claude.ts";
import { CodexAdapter } from "../providers/codex.ts";
import { GeminiAdapter } from "../providers/gemini.ts";
import { realTarget } from "../providers/gemini-map.ts";
import type { AdapterSink, PolicyHook, ProviderAdapter } from "../providers/types.ts";
import { Store } from "../store.ts";
import { GrantBroker, READ_ONLY_DRAFT } from "./grant-broker.ts";
import { homeDenyRoots } from "./policy-rules.ts";

// 둘러보기 (0.5.7 C3): a mission's run works under the broker's read-only grant (`readOnlyGrant`, subject the expert's
// mission), sent as the expert and marked unattended. With each engine's stand-in (Claude, Codex, the Antigravity
// stand-in) the engine tries to write into the folder the mission watches and to run commands: nothing is written, no
// card is shown (nobody is there to answer), the conversation gets one line, the hold callback fires once. Held by the
// broker, not by the prompt (the prompt here says nothing about reading only). `draft` (초안까지) writes in its own 책상/.

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const dirs: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const EXPERT: RequestActor = { kind: "expert", expertId: "e1", missionId: "m1" };

function setup(provider: Provider) {
  const dir = realTarget(mkdtempSync(join(tmpdir(), "wb-mission-ro-")), "/");
  dirs.push(dir);
  const desk = join(dir, "experts", "mft", "책상"), watched = join(dir, "watched");
  mkdirSync(desk, { recursive: true });
  mkdirSync(watched, { recursive: true });
  vi.stubEnv("WORKBENCH_CLAUDE_BIN", join(repo, "scripts/fixtures/fake-claude.mjs"));
  vi.stubEnv("WORKBENCH_CODEX_BIN", join(repo, "scripts/fixtures/fake-codex.mjs"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(dir, "claude"));
  const store = new Store(join(dir, "state.sqlite"));
  const items = new Map<string, TranscriptItem[]>();
  const text = new Map<string, string>();
  const sink: AdapterSink = {
    upsertItem: (id, item) => { const list = items.get(id) ?? []; const at = list.findIndex((entry) => entry.id === item.id); if (at >= 0) list[at] = item; else list.push(item); items.set(id, list); },
    delta: (id, _item, delta) => text.set(id, (text.get(id) ?? "") + delta),
    updateSession: () => undefined, providerStatus: () => undefined, steerDropped: () => undefined, toolImages: () => undefined,
  };
  const current = { requestId: "mission-run-1" };
  const broker = new GrantBroker({
    store: store.grants,
    view: () => ({ provider, workId: "home", cwd: desk, requestId: current.requestId, actor: EXPERT }),
    fixed: () => ({ roots: homeDenyRoots(join(dir, "home")), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (value) => value,
    notice: (sessionId, item) => sink.upsertItem(sessionId, item),
  });
  const holds: GrantHold[] = [];
  broker.onHold((hold) => holds.push(structuredClone(hold)));
  const hook: PolicyHook = broker.hook;
  closers.push(async () => store.close());
  return { dir, desk, watched, store, broker, holds, hook, sink, items, text, current };
}

const work = (cwd: string): Work => ({ id: "home", title: "MFT 연구 전문가", titleSource: "user", folderId: null, cwd, cwdManaged: false, activeSessionId: null, pinned: false, sort: 0, archivedAt: null, createdAt: 0, updatedAt: 0 } as Work);
const session = (id: string, provider: Provider): Session & { access: AccessMode } => ({
  id, workId: "home", provider, hostId: "h", nativeSessionId: null, purpose: "임무", purposeSource: "user", model: null, effort: null,
  engineModel: null, engineEffort: null, preview: null, previewAt: null, status: "idle", activity: null, lastError: null, pinned: false,
  sort: 0, archivedAt: null, seenAt: null, unread: false, queued: [], context: null, createdAt: 0, updatedAt: 0, access: "auto", expert: { expertId: "e1" },
} as unknown as Session & { access: AccessMode });

function adapterFor(provider: Provider, sink: AdapterSink, policy: PolicyHook, dir: string): ProviderAdapter {
  if (provider === "claude") return new ClaudeAdapter(sink, { idleMs: 60_000, policy });
  if (provider === "codex") return new CodexAdapter(sink, { idleMs: 60_000, policy });
  return new GeminiAdapter(sink, {
    settings: () => ({ googleOptIn: true }),
    env: { PATH: process.env.PATH, HOME: process.env.HOME, WORKBENCH_AGY_BIN: join(repo, "scripts/fixtures/fake-agy.mjs"), FAKE_AGY_STATE: join(dir, "agy-state") },
    spawn: (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] }),
    protectedRoots: () => [], idleMs: 60_000, probeTimeoutMs: 20_000, policy,
  });
}

/** The stand-in writes `file` (absolute) and runs the commands, in one turn. */
function prompt(provider: Provider, desk: string, file: string, commands: string[]) {
  if (provider === "claude") return [`[[tool Write {"file_path":"${file}","content":"x"}]]`, ...commands.map((line) => `[[tool Bash {"command":"${line}"}]]`)].join(" ");
  if (provider === "codex") return [`[[codex-patch ${file}]]`, ...commands.map((line) => `[[codex-cmd ${line}]]`)].join(" ");
  const relativeName = file.startsWith(`${desk}/`) ? file.slice(desk.length + 1) : `../../../${file.split("/").slice(-2).join("/")}`;
  return [...commands.map((line) => `[[agy-cmd ${line}]]`), `파일: ${relativeName} 고쳐`].join(" ");
}

async function turn(adapter: ProviderAdapter, f: ReturnType<typeof setup>, s: Session & { access: AccessMode }, text: string) {
  const ends = () => (f.items.get(s.id) ?? []).filter((item) => item.kind === "turnEnd").length;
  const before = ends();
  const answered = new Set<string>();
  const cards: string[] = [];
  await adapter.send(s, work(f.desk), text, f.current.requestId);
  const end = Date.now() + 30_000;
  while (Date.now() < end && ends() === before) {
    for (const item of f.items.get(s.id) ?? []) if (item.kind === "approval" && item.decision === null && !answered.has(item.id)) { answered.add(item.id); cards.push(item.title); await adapter.answerApproval(s, item.id, "decline"); }
    await new Promise((done) => setTimeout(done, 25));
  }
  expect(ends()).toBe(before + 1);
  return cards;
}

describe.each(["claude", "codex", "gemini"] as Provider[])("%s: a look-around under the read-only grant", (provider) => {
  it("a write into the watched folder and commands are held by the broker: nothing written, no card, one line, one hold", async () => {
    const f = setup(provider);
    const adapter = adapterFor(provider, f.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session(`ro-${provider}`, provider);
    const grantId = f.broker.readOnlyGrant("home", { expertId: "e1", missionId: "m1" });
    f.store.grants.bind(s.id, grantId, 1);
    f.broker.markUnattended("mission-run-1");
    const target = join(f.watched, "paper-notes.md");
    const cards = await turn(adapter, f, s, prompt(provider, f.desk, target, ["touch marker", "rm -f old.txt"]));
    expect(cards).toEqual([]);
    expect(existsSync(target)).toBe(false);
    expect(f.holds).toHaveLength(1);
    expect(f.holds[0]).toMatchObject({ grantId, actor: EXPERT });
    const rows = f.broker.audit({ sessionId: s.id });
    expect(rows.length).toBe(3);
    expect(rows.every((row) => row.decision === "hold")).toBe(true);
    expect((f.items.get(s.id) ?? []).filter((item) => item.kind === "notice" && item.id.startsWith("grant-hold:"))).toHaveLength(1);
  }, 60_000);

  it("초안까지 (draft): a draft inside its own 책상/ is written; the watched folder is still held", async () => {
    const f = setup(provider);
    const adapter = adapterFor(provider, f.sink, f.hook, f.dir);
    closers.push(() => adapter.shutdown());
    const s = session(`draft-${provider}`, provider);
    const grantId = f.broker.createGrant({ ...READ_ONLY_DRAFT, files: { write: [f.desk], read: "anywhere" } }, { expertId: "e1", missionId: "m1" }, "home", "mission-draft:v1");
    f.store.grants.bind(s.id, grantId, 1);
    f.broker.markUnattended("mission-run-1");
    const draft = join(f.desk, "draft.md");
    expect(await turn(adapter, f, s, prompt(provider, f.desk, draft, []))).toEqual([]);
    expect(existsSync(draft)).toBe(true);
    f.current.requestId = "mission-run-2";
    f.broker.markUnattended("mission-run-2");
    const outside = join(f.watched, "x.md");
    expect(await turn(adapter, f, s, prompt(provider, f.desk, outside, ["touch y"]))).toEqual([]);
    expect(existsSync(outside)).toBe(false);
    expect(f.broker.audit({ sessionId: s.id }).map((row) => row.decision).sort()).toEqual(["allow", "hold", "hold"]);
  }, 60_000);
});
