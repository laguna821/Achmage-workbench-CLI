import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Store } from "../store.ts";
import { hubWaitKeys } from "./limit-rules.ts";
import { FolderWatcher, temporaryName, type WatchDeps } from "./watch-service.ts";

// 0.5.7 F3 — the folder watcher's events as a table: create, change, touch, rename, rename back, temporary names, a file
// still being written, a burst, a restart, a folder that goes away and comes back, a link, the deny list, a team wait.
// fs.watch is replaced by a stand-in (the rig scripts/limits-check.ts uses the real one); looks are driven by `sync()`
// with a clock, so "unchanged for SETTLE_MS" is exact.

const cleanups: (() => void)[] = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

const SETTLE = 3_000;

function setup(extra: Partial<WatchDeps> = {}, dir = mkdtempSync(join(tmpdir(), "wb-watch-"))) {
  const store = new Store(join(dir, "state.sqlite"));
  const folder = join(dir, "받은 논문");
  mkdirSync(folder, { recursive: true });
  const clock = { now: 1_000_000 };
  const wakes: { missionId: string; files: string[] }[] = [];
  const notices: string[] = [];
  const appeared: string[] = [];
  const watched: string[] = [];
  const missions = { list: [{ missionId: "m1", folders: [folder] }] };
  const make = () => new FolderWatcher({
    store: store.limits, missions: () => missions.list, wake: async (missionId, files) => { wakes.push({ missionId, files }); },
    notice: (_id, _key, text) => notices.push(text), fileAppeared: async (path) => { appeared.push(path); }, now: () => clock.now, settleMs: SETTLE, burstMs: 1, rescanMs: 0,
    watch: ((path: string) => { watched.push(path); const fake = new EventEmitter() as EventEmitter & { close(): void }; fake.close = () => {}; return fake; }) as never,
    ...extra,
  });
  let watcher = make();
  /** Two looks SETTLE apart (what a file needs to count), then the burst goes. */
  const settle = async () => { await watcher.sync(); clock.now += SETTLE + 1; await watcher.sync(); await watcher.flush(); };
  const restart = () => { watcher.close(); watcher = make(); return watcher; };
  cleanups.push(() => { watcher.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, folder, clock, wakes, notices, appeared, watched, missions, settle, restart, get watcher() { return watcher; } };
}

type Fixture = ReturnType<typeof setup>;
const names = (f: Fixture) => f.wakes.flatMap((wake) => wake.files.map((file) => file.slice(f.folder.length + 1)));

describe("names that never wake (generated)", () => {
  const rows: [string, boolean][] = [
    [".~lock.보고서.docx#", true], ["~$보고서.docx", true], [".보고서.swp", true], ["보고서.swp", true], [".hidden", true], ["논문.pdf.part", true],
    ["논문.pdf.crdownload", true], ["보고서.docx~", true], ["#보고서#", true], ["x.tmp", true], ["논문.pdf", false], ["보고서.hwpx", false], ["노트.md", false],
  ];
  it.each(rows)("%s → temporary %s", (name, temp) => { expect(temporaryName(name)).toBe(temp); });
});

describe("the watcher's events", () => {
  it("baseline: what is already there wakes nothing; a new file wakes ONCE naming it", async () => {
    const f = setup();
    writeFileSync(join(f.folder, "있던 것.pdf"), "old");
    await f.settle();
    expect(f.wakes).toEqual([]);
    writeFileSync(join(f.folder, "새 논문.pdf"), "new");
    await f.settle();
    expect(names(f)).toEqual(["새 논문.pdf"]);
    await f.settle();
    expect(f.wakes).toHaveLength(1);
    expect(f.watcher.states("m1")).toMatchObject([{ path: f.folder, state: "watching", line: null, seen: 2 }]);
  });

  it("change → wakes; touch without change → nothing; rename → the new name wakes; rename back → nothing", async () => {
    const f = setup();
    await f.settle();
    const path = join(f.folder, "a.pdf");
    writeFileSync(path, "v1"); await f.settle();
    writeFileSync(path, "v2"); await f.settle();
    utimesSync(path, new Date(), new Date(Date.now() + 5_000)); await f.settle();
    renameSync(path, join(f.folder, "b.pdf")); await f.settle();
    renameSync(join(f.folder, "b.pdf"), path); await f.settle();
    expect(f.wakes.map((wake) => wake.files.map((file) => file.slice(f.folder.length + 1)))).toEqual([["a.pdf"], ["a.pdf"], ["b.pdf"]]);
  });

  it("a file still being written waits until its size and time stand still for the settle time", async () => {
    const f = setup();
    await f.settle();
    const path = join(f.folder, "큰 파일.pdf");
    writeFileSync(path, "1");
    await f.watcher.sync();
    f.clock.now += 1_000; writeFileSync(path, "12"); await f.watcher.sync();
    f.clock.now += 1_000; writeFileSync(path, "123"); await f.watcher.sync(); await f.watcher.flush();
    expect(f.wakes).toEqual([]);
    f.clock.now += SETTLE + 1; await f.watcher.sync(); await f.watcher.flush();
    expect(names(f)).toEqual(["큰 파일.pdf"]);
  });

  it("temporary names and links never wake; a burst of files is ONE wake naming them all", async () => {
    const f = setup();
    await f.settle();
    for (const name of [".~lock.a.docx#", "~$a.docx", ".a.swp", "a.part", ".숨김"]) writeFileSync(join(f.folder, name), "x");
    const outside = join(f.dir, "밖.pdf");
    writeFileSync(outside, "secret");
    symlinkSync(outside, join(f.folder, "링크.pdf"));
    for (let i = 0; i < 30; i += 1) writeFileSync(join(f.folder, `논문 ${String(i).padStart(2, "0")}.pdf`), `p${i}`);
    await f.settle();
    expect(f.wakes).toHaveLength(1);
    expect(f.wakes[0]!.files).toHaveLength(30);
    expect(names(f).every((name) => name.startsWith("논문 "))).toBe(true);
  });

  it("a restart remembers: nothing wakes again; a file that came while it was off wakes once", async () => {
    const f = setup();
    await f.settle();
    writeFileSync(join(f.folder, "a.pdf"), "a"); await f.settle();
    f.restart();
    writeFileSync(join(f.folder, "while-off.pdf"), "b");
    await f.settle();
    expect(names(f)).toEqual(["a.pdf", "while-off.pdf"]);
  });

  it("a folder that goes away pauses the watch with a line; when it comes back watching goes on", async () => {
    const f = setup();
    await f.settle();
    rmSync(f.folder, { recursive: true, force: true });
    await f.settle();
    expect(f.watcher.states("m1")).toMatchObject([{ state: "paused", line: expect.stringContaining("지켜보는 폴더를 찾지 못해 지켜보기를 멈췄습니다") }]);
    expect(f.notices).toEqual([expect.stringContaining("지켜보기를 멈췄습니다")]);
    mkdirSync(f.folder);
    writeFileSync(join(f.folder, "돌아온 뒤.pdf"), "x");
    await f.settle();
    expect(f.watcher.states("m1")[0]!.state).toBe("watching");
    expect(f.notices.at(-1)).toContain("다시 보여");
    expect(names(f)).toEqual(["돌아온 뒤.pdf"]);
  });

  it("a folder on the deny list is refused (no watcher); bounded watchers: the folder and subfolders two deep", async () => {
    const f = setup({ placeProblem: (path) => (path.includes("받은 논문") ? "이 폴더는 지켜볼 수 없습니다(비밀 보관함)." : null) });
    await f.settle();
    expect(f.watcher.states("m1")).toMatchObject([{ state: "refused", line: "이 폴더는 지켜볼 수 없습니다(비밀 보관함)." }]);
    expect(f.watched).toEqual([]);
    const g = setup();
    mkdirSync(join(g.folder, "1", "2", "3"), { recursive: true });
    await g.settle();
    expect(g.watched.map((path) => path.slice(g.folder.length))).toEqual(["", "/1", "/1/2"]);
  });

  it("a team step waiting on a folder: a new file is told (fileAppeared) once; what was there when the wait began is not", async () => {
    const f = setup();
    f.missions.list = [];
    const team = join(f.dir, "프로젝트", "회신");
    mkdirSync(team, { recursive: true });
    writeFileSync(join(team, "예전 회신.pdf"), "old");
    const w = f.restart();
    (w as unknown as { deps: WatchDeps }).deps.teamFolders = () => [team];
    await f.settle();
    expect(f.appeared).toEqual([]);
    writeFileSync(join(team, "새 회신.pdf"), "new");
    await f.settle();
    await f.settle();
    expect(f.appeared.map((path) => path.slice(team.length + 1))).toEqual(["새 회신.pdf"]);
  });
});

describe("hub wait keys", () => {
  it.each([
    [{ kind: "github", source: "owner/repo", eventType: "issues" }, ["owner/repo:issues", "owner:repo", "owner:repo:issues", "github:owner:repo"]],
    [{ kind: "slack", source: "T1/C2", eventType: "message" }, ["T1:C2", "T1:C2:message", "slack:T1:C2"]],
  ])("%o", (event, includes) => {
    const keys = hubWaitKeys(event);
    for (const key of includes) if (/^[\w.:@-]+$/.test(key)) expect(keys).toContain(key);
    expect(keys.every((key) => /^[\w.:@-]{1,120}$/.test(key))).toBe(true);
  });
});
