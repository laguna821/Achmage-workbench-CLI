import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WEEKLY_TEMPLATE_DEFAULT, type Artifact, type PersonLedger, type WorkbenchEvent, type Work, type WorkflowRun } from "@workbench/contracts";
import { AttentionStore } from "./attention-store.ts";
import { AttentionNumber } from "./attention.ts";
import { lastSlot, SheetService, type SheetDeps } from "./sheet-service.ts";
import { SheetStore } from "./sheet-store.ts";

// 0.5.8 55c, the gateway side: the weekly clock (off by default, once per week, the attention number, lapse, never twice),
// the template, 남기기 into a fixture vault's inbox (nothing else in the vault changes), the documents of the project, and
// that nothing reaches an engine. The clock is injected; days are found from a fixed local date, never today's.

const DAY = 86_400_000, H = 3_600_000;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const temp = () => { const dir = mkdtempSync(join(process.env.TMPDIR && process.env.TMPDIR !== "/tmp" ? process.env.TMPDIR : "/var/tmp", "sheets-")); dirs.push(dir); return dir; };

/** The first Wednesday 10:00 (local) on or after a fixed date. */
function wednesday(): number {
  const date = new Date(2030, 0, 1, 10, 0, 0, 0);
  while (date.getDay() !== 3) date.setDate(date.getDate() + 1);
  return date.getTime();
}
/** Friday 15:00 of the same week as a Wednesday. */
const fridayOf = (wed: number) => { const date = new Date(wed); date.setDate(date.getDate() + 2); date.setHours(15, 0, 0, 0); return date.getTime(); };

const ALLOWED_DEPS = new Set(["store", "bots", "works", "ledger", "results", "cards", "documents", "talks", "attention", "dataDir", "vaultRoot", "scrub", "publish", "now"]);

function kit(options: { vault?: string | null; daily?: number } = {}) {
  const data = temp(), project = temp();
  const db = new DatabaseSync(":memory:");
  const meta = new Map<string, string>();
  if (options.daily !== undefined) meta.set("attention.daily", String(options.daily));
  const metaApi = { get: (key: string) => meta.get(key) ?? null, set: (key: string, value: string) => { meta.set(key, value); } };
  const store = new SheetStore(db, metaApi);
  const attention = new AttentionNumber({ store: new AttentionStore(db), getMeta: metaApi.get, setMeta: metaApi.set });
  let now = wednesday();
  const run: WorkflowRun = {
    id: "run-1", workId: "work-1", teamId: "t", proposalId: null, title: "HNMR 요청서", goal: "", doneCriteria: [], state: "running", createdAt: now - 2 * DAY, updatedAt: now, endedAt: null,
    steps: [{ id: "s1", runId: "run-1", seq: 1, memberId: "m", kind: "work", instruction: "", handsOver: [], state: "verified", attempt: 1, commandId: null, sessionId: null, waiting: null, outputs: [], summary: null, verdict: null, startedAt: now - DAY, endedAt: now - DAY, role: "작성" },
      { id: "s2", runId: "run-1", seq: 2, memberId: "m2", kind: "review", instruction: "", handsOver: [], state: "running", attempt: 1, commandId: null, sessionId: null, waiting: null, outputs: [], summary: null, verdict: null, startedAt: now, endedAt: null, role: "검토" }],
  };
  const works = new Map<string, Work>([["work-1", { id: "work-1", title: "요청서", cwd: project } as Work]]);
  const artifacts: Artifact[] = [];
  const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  const documents = {
    list: () => artifacts,
    track: (workId: string, _cwd: string, path: string) => {
      const data = readFileSync(path);
      const found = artifacts.find((entry) => entry.path === path);
      if (found) { if (found.sha256 !== sha(data)) { found.revision += 1; found.sha256 = sha(data); } return null; }
      artifacts.push({ id: `art-${artifacts.length + 1}`, workId, path, name: path.split("/").at(-1)!, format: "markdown", revision: 1, sha256: sha(data), size: data.length, diskState: "same", readBy: {}, createdAt: now, updatedAt: now } as Artifact);
      return null;
    },
  };
  const events: WorkbenchEvent[] = [];
  const ledger: PersonLedger = { version: 1, runId: "run-1", workId: "work-1", title: run.title, state: "running", ended: false, endedAt: null, counts: { answered_question: 0, decided_card: 1, edited: 0, took_over: 0, chose: 0, passed: 0, system_first: 0 }, steps: 1, stepsAtLeast: false, outsideUnknown: true, waitedMs: 0, outside: { state: "not_asked", line: null, at: null, place: null }, baseline: { today: 3, plan: 1, unmarked: 0, noTeam: false }, items: [{ unit: "decided_card", kind: "plan_approval", label: "작전지도 승인", at: now - 2 * DAY + H, place: "pc", stepSeq: null, waitedMs: 1 }], line: "지금 내가 하던 것 3가지 → 계획은 1가지 → 지금까지 한 것 1가지(정한 카드 1)", unknown: [] };
  const accessed = new Set<string>();
  const raw: SheetDeps = {
    store, attention, dataDir: data, scrub: (text) => text.replace(/sk-[A-Za-z0-9]+/g, "[가림]"), publish: (event) => { events.push(event); }, now: () => now,
    bots: { record: () => null, revisions: () => [], list: () => [], current: () => null, runs: { run: (id) => (id === run.id ? run : null), runs: (workId) => (workId === null || workId === run.workId ? [run] : []), runJournal: () => [] } },
    works: () => works, ledger: () => ledger, results: () => null, cards: async () => [], documents, talks: () => [], vaultRoot: () => options.vault ?? null,
  };
  const deps = new Proxy(raw, { get: (target, key) => { accessed.add(String(key)); return Reflect.get(target, key); } });
  const service = new SheetService(deps);
  return { service, store, attention, events, project, data, artifacts, run, accessed, set: (at: number) => { now = at; }, now: () => now, meta };
}

/** Every name, size and byte under a folder (the vault must not change but for the one new note). */
function tree(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name), stat = statSync(path);
      if (stat.isDirectory()) { out.set(relative(root, path) + "/", String(stat.mtimeMs)); walk(path); }
      else out.set(relative(root, path), `${stat.size}:${stat.mtimeMs}:${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
    }
  };
  walk(root);
  return out;
}

describe("the weekly clock", () => {
  it("is off by default: weeks pass, nothing is made", async () => {
    const k = kit();
    expect(k.service.view().settings).toMatchObject({ on: false, day: 5, hour: 15 });
    for (let day = 0; day < 21; day += 1) { k.set(wednesday() + day * DAY); await k.service.tick(); }
    expect(k.store.pages()).toHaveLength(0);
    expect(k.service.view().next).toBeNull();
  });

  it("on: one page at the person's slot, never twice for the week, offered under the attention number, lapses after three days", async () => {
    const k = kit();
    const wed = wednesday(), fri = fridayOf(wed);
    k.service.setSettings({ on: true });
    expect(k.service.view().next).toBe(fri);
    k.set(fri - H); await k.service.tick();
    expect(k.store.pages()).toHaveLength(0);
    k.set(fri + 30_000); await k.service.tick();
    const [page] = k.store.pages();
    expect(page).toMatchObject({ state: "offered", messenger: true, from: fri - 7 * DAY, until: fri });
    expect(page!.sheet.markdown).toContain("## ① 이번 주에 끝난 것");
    expect(k.attention.today(k.now()).byKind.weekly_page).toBe(1);
    for (let index = 0; index < 5; index += 1) { k.set(fri + (index + 1) * H); await k.service.tick(); }
    expect(k.store.pages()).toHaveLength(1);
    expect(k.service.live()).toHaveLength(1);
    // three days later: gone, its text dropped; the week is never made again
    k.set(fri + 3 * DAY + 60_000); await k.service.tick();
    expect(k.store.pages()[0]).toMatchObject({ state: "lapsed" });
    expect(k.store.pages()[0]!.sheet.markdown).toBe("");
    expect(k.service.live()).toHaveLength(0);
    k.set(fri + 4 * DAY); await k.service.tick();
    expect(k.store.pages()).toHaveLength(1);
    expect(() => k.service.open(page!.id)).toThrow(/사라진/);
    // the next week: one more
    k.set(fri + 7 * DAY + 60_000); await k.service.tick();
    expect(k.store.pages()).toHaveLength(2);
    expect(lastSlot(k.now(), { day: 5, hour: 15 })).toBe(new Date(fri).setDate(new Date(fri).getDate() + 7));
  });

  it("past the number: the page stays on the PC only (not to the messengers)", async () => {
    const k = kit({ daily: 0 });
    k.service.setSettings({ on: true });
    k.set(fridayOf(wednesday()) + 60_000); await k.service.tick();
    expect(k.store.pages()[0]).toMatchObject({ state: "offered", messenger: false });
    expect(k.service.live()).toHaveLength(1);
  });

  it("turned on after this week's slot: the first page is next week's; turned off: the waiting invitation goes", async () => {
    const k = kit();
    const fri = fridayOf(wednesday());
    k.set(fri + DAY);
    k.service.setSettings({ on: true, day: 5, hour: 15 });
    await k.service.tick();
    expect(k.store.pages()).toHaveLength(0);
    k.set(fri + 7 * DAY + 1); await k.service.tick();
    expect(k.store.pages()).toHaveLength(1);
    k.service.setSettings({ on: false });
    expect(k.store.pages()[0]!.state).toBe("lapsed");
    k.set(fri + 14 * DAY + 1); await k.service.tick();
    expect(k.store.pages()).toHaveLength(1);
  });

  it("the person's day and hour", async () => {
    const k = kit();
    const wed = wednesday();
    k.service.setSettings({ on: true, day: 1, hour: 9 });
    expect(() => k.service.setSettings({ day: 7 })).toThrow();
    expect(() => k.service.setSettings({ hour: 24 })).toThrow();
    const monday = new Date(wed); monday.setDate(monday.getDate() + 5); monday.setHours(9, 0, 0, 0);
    expect(k.service.view().next).toBe(monday.getTime());
    k.set(monday.getTime() + 1); await k.service.tick();
    expect(k.store.pages()).toHaveLength(1);
  });
});

describe("the template", () => {
  it("default shipped; the edited words are used; a broken one falls back with a plain line", async () => {
    const k = kit();
    expect(k.service.template()).toMatchObject({ own: false, problem: null, text: WEEKLY_TEMPLATE_DEFAULT });
    k.service.writeTemplate(WEEKLY_TEMPLATE_DEFAULT.replace("2. 써 본 것", "2. 이번 주에 실제로 해 본 것"));
    expect(existsSync(join(k.data, "sheets", "주간-돌아보기-양식.md"))).toBe(true);
    const fri = fridayOf(wednesday());
    expect((await k.service.weeklySheet(fri - 7 * DAY, fri)).markdown).toContain("## ② 이번 주에 실제로 해 본 것");
    k.service.writeTemplate("## 네 질문\n1. 하나\n");
    const broken = await k.service.weeklySheet(fri - 7 * DAY, fri);
    expect(broken.markdown).toContain("## ② 써 본 것");
    expect(broken.markdown).toContain("> 양식을 그대로 쓰지 못해 기본 질문으로 만들었습니다: 양식의 「네 질문」에 2번 줄이 없습니다.");
    expect(k.service.template().problem).toMatch(/2번 줄/);
  });
});

describe("남기기", () => {
  it("writes ONE new note into the vault's inbox folder; nothing else in the vault changes; inert; once", async () => {
    const vault = temp();
    mkdirSync(join(vault, "01. Inbox"));
    mkdirSync(join(vault, "10. Data"));
    writeFileSync(join(vault, "10. Data", "원본.md"), "---\ntags: [a]\n---\n[[링크]] #태그\n");
    writeFileSync(join(vault, "01. Inbox", "기존.md"), "그대로\n");
    const k = kit({ vault });
    k.run.title = "[[원본]] #태그 일감";
    k.service.setSettings({ on: true });
    const fri = fridayOf(wednesday());
    k.set(fri + 60_000); await k.service.tick();
    const page = k.store.pages()[0]!;
    const before = tree(vault);
    k.set(fri + H);
    k.service.open(page.id);
    const kept = k.service.keep(page.id);
    expect(kept).toMatchObject({ state: "kept", kept: { where: "vault" } });
    expect(kept.kept!.path.startsWith(join(vault, "01. Inbox"))).toBe(true);
    const after = tree(vault);
    const added = [...after.keys()].filter((key) => !before.has(key));
    expect(added).toEqual([relative(vault, kept.kept!.path)]);
    for (const [key, value] of before) if (key !== "01. Inbox/") expect(after.get(key)).toBe(value);
    const text = readFileSync(kept.kept!.path, "utf8");
    expect(text).not.toMatch(/^tags:/m);
    expect(text).not.toMatch(/(^|[^\\])\[\[|(^|\s)#[^\s#\\]/m);
    expect(text).toContain("\\[\\[원본\\]\\]");
    // the kept invitation is no longer offered; keeping again changes nothing
    expect(k.service.live()).toHaveLength(0);
    expect(() => k.service.keep(page.id)).not.toThrow();
    expect(readdirSync(join(vault, "01. Inbox"))).toHaveLength(2);
  });

  it("no vault: Workbench's own folder", async () => {
    const k = kit();
    k.service.setSettings({ on: true });
    k.set(fridayOf(wednesday()) + 60_000); await k.service.tick();
    const kept = k.service.keep(k.store.pages()[0]!.id);
    expect(kept.kept).toMatchObject({ where: "workbench" });
    expect(kept.kept!.path.startsWith(join(k.data, "sheets"))).toBe(true);
  });
});

describe("pages as documents of the project", () => {
  it("a new revision each time; a file someone changed is never written over", async () => {
    const k = kit();
    const first = await k.service.handoverOfRun("run-1");
    expect(first.problem).toBeNull();
    expect(first.document!.path).toBe(join(k.project, "넘겨주는 글", "HNMR 요청서.md"));
    expect(first.document!.revision).toBe(1);
    k.run.steps[1]!.state = "verified";
    const second = await k.service.handoverOfRun("run-1");
    expect(second.document!.path).toBe(first.document!.path);
    expect(second.document!.revision).toBe(2);
    writeFileSync(first.document!.path, "내가 고친 글\n");
    k.run.state = "done";
    const third = await k.service.handoverOfRun("run-1");
    expect(third.document!.path).toBe(join(k.project, "넘겨주는 글", "HNMR 요청서 (2).md"));
    expect(readFileSync(first.document!.path, "utf8")).toBe("내가 고친 글\n");
    const show = await k.service.showcaseOfRun("run-1");
    expect(show.document!.path).toBe(join(k.project, "보여 줄 한 장", "HNMR 요청서.md"));
    expect(show.sheet.markdown.split("\n")[2]).toBe("지금 내가 하던 것 3가지 → 계획은 1가지 → 지금까지 한 것 1가지(정한 카드 1)");
    const work = await k.service.handoverOfWork("work-1");
    expect(work.document!.name).toBe("프로젝트 전체.md");
    const plan = await k.service.showcaseOfPlan("work-1", null);
    expect(plan.sheet.title).toMatch(/되풀이하는 일/);
    expect(k.events.some((event) => event.type === "bots.changed" && event.sheets)).toBe(true);
  });

  it("nothing reaches an engine: the service reads only its listed records", async () => {
    const k = kit();
    await k.service.handoverOfRun("run-1");
    await k.service.showcaseOfRun("run-1");
    k.service.setSettings({ on: true });
    k.set(fridayOf(wednesday()) + 60_000); await k.service.tick();
    k.service.keep(k.store.pages()[0]!.id);
    for (const key of k.accessed) expect(ALLOWED_DEPS.has(key), `unexpected dependency ${key}`).toBe(true);
    // no dependency of the service can send a request, submit a task or reach a model
    expect([...k.accessed].some((key) => /send|submit|task|engine|model|session/i.test(key))).toBe(false);
  });
});
