import { mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { browserOn } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";

// 0.6.2 B1: the browser is on in every conversation; only the person's switch turns it off. Up to 0.6.1 a conversation
// made from the window stored `browser: false` whenever the switch had not been turned on (http.ts).

const dirs: string[] = [];
const open: { manager: SessionManager; store: Store }[] = [];
afterEach(async () => {
  for (const { manager, store } of open.splice(0)) { await manager.shutdown(); store.close(); }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function start(dir: string) {
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "here", hostLabel: "여기", managedWorksDir: dir, dataDir: dir });
  open.push({ manager, store });
  return { store, manager };
}
async function stop(at: { manager: SessionManager; store: Store }) {
  open.splice(open.indexOf(at), 1);
  await at.manager.shutdown(); at.store.close();
}

it("reads a stored false from before 0.6.2 once as unset (on), keeps a team member's, and the person's switch after that", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-browser-default-"));
  dirs.push(dir);
  const first = start(dir);
  const work = first.manager.createWork({ title: "프로젝트", cwd: dir });
  const plain = first.manager.createSession(work.id, { provider: "claude", browser: false });
  const member = first.manager.createSession(work.id, { provider: "codex", browser: false });
  first.store.saveSession({ ...first.manager.view.sessions.get(member.id)!, teamMember: { teamId: "t", memberId: "m" } });
  const on = first.manager.createSession(work.id, { provider: "codex", browser: true });
  const unset = first.manager.createSession(work.id, { provider: "claude" });
  // As a data folder of 0.6.1 left it: never read this way.
  (first.store as unknown as { db: DatabaseSync }).db.prepare("DELETE FROM meta WHERE key = ?").run("browser.defaultOn");
  await stop(first);

  const second = start(dir);
  const read = (id: string) => second.manager.view.sessions.get(id)!;
  expect(read(plain.id).browser).toBeUndefined();
  expect(browserOn(read(plain.id))).toBe(true);
  expect(read(member.id).browser).toBe(false);
  expect(read(on.id).browser).toBe(true);
  expect(browserOn(read(unset.id))).toBe(true);
  expect(second.store.getMeta("browser.defaultOn")).toBe("0.6.2");
  // From now on a false is the person's switch: kept across restarts.
  second.manager.updateSession(plain.id, { browser: false });
  await stop(second);
  const third = start(dir);
  expect(third.manager.view.sessions.get(plain.id)?.browser).toBe(false);
  expect(browserOn(third.manager.view.sessions.get(unset.id))).toBe(true);
});

it("a new conversation has the browser unless it was switched off before the first message", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-browser-new-"));
  dirs.push(dir);
  const { manager } = start(dir);
  const work = manager.createWork({ title: "프로젝트", cwd: dir });
  expect(browserOn(manager.createSession(work.id, { provider: "claude" }))).toBe(true);
  expect(browserOn(manager.createSession(work.id, { provider: "codex", browser: undefined }))).toBe(true);
  expect(manager.createSession(work.id, { provider: "codex", browser: false }).browser).toBe(false);
});
