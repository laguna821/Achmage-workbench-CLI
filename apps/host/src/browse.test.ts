import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { browserSessionName, type AccessMode, type AgentBrowserStatus, type Session, type TranscriptItem, type Work } from "@workbench/contracts";
import { AgentBrowser, readSignedIn, signedInSites, type BrowseHost } from "./browse.ts";
import { BrowserSites } from "./browser-sites.ts";
import { Store } from "./store.ts";
import { GrantBroker } from "./bots/grant-broker.ts";
import { browserCommandKind } from "./browse-policy.ts";
import { claudeSdkEnv, engineEnv } from "./engine-env.ts";
import { HttpError } from "./errors.ts";

// The agent browser in the gateway, with the stand-in CLI (no browser): the wrapper on an
// engine's PATH, the spool, the access rules with approval cards, pause, blocked commands, the
// Codex thread map and what the engines get.

const FAKE_CLI = resolve("scripts/fixtures/fake-playwright-cli.mjs");
const dirs: string[] = [];
const browsers: AgentBrowser[] = [];
afterEach(async () => {
  for (const browser of browsers.splice(0)) await browser.shutdown();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(access: AccessMode = "full", provider: Session["provider"] = "claude", waitGraceMs?: number, cliPath = FAKE_CLI, host: Partial<BrowseHost> = {}, over: Partial<Session> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "wb-browse-"));
  const cwd = mkdtempSync(join(tmpdir(), "wb-browse-work-"));
  dirs.push(dataDir, cwd);
  process.env.FAKE_PWCLI_DIR = join(dataDir, "fake");
  const session = { id: "5a1e0c3d-aaaa-bbbb-cccc-ddddeeeeffff", workId: "w1", provider, status: "running", browser: true, nativeSessionId: provider === "codex" ? "thread-1" : null, archivedAt: null, purpose: "메일", ...over } as unknown as Session;
  const work = { id: "w1", cwd } as Work;
  const items: TranscriptItem[] = [];
  const statuses: AgentBrowserStatus[] = [];
  const state = { session, access };
  const browser = new AgentBrowser({ dataDir, cli: cliPath, idleCloseMs: 60_000, waitGraceMs });
  browsers.push(browser);
  browser.bind({
    lookup: (id) => (id === state.session.id ? { session: state.session, work, access: state.access } : null),
    sessions: () => [state.session],
    upsertItem: (_id, item) => {
      const index = items.findIndex((entry) => entry.id === item.id);
      if (index >= 0) items[index] = item;
      else items.push(item);
    },
    updateSession: (_id, patch) => {
      state.session = { ...state.session, ...patch };
    },
    publish: (status) => statuses.push(status),
    ...host,
  });
  // Its engine was handed the browser (the variables of its process): the conversation's spool is made (0.6.2 B1).
  browser.engineHooks().sessionEnv(state.session);
  const name = browserSessionName(session.id);
  /** The wrapper as an engine's shell runs it: by name on PATH, in the work folder. */
  const cli = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; out: string }>((done) => {
      const child = spawn("playwright-cli", args, { cwd, env: { ...process.env, ...env, PATH: `${browser.paths.bin}${delimiter}${process.env.PATH}` } });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("exit", (code) => done({ code, out }));
    });
  const approvals = () => items.filter((item): item is Extract<TranscriptItem, { kind: "approval" }> => item.kind === "approval");
  const until = async (what: () => boolean, ms = 5000) => {
    const end = Date.now() + ms;
    while (!what() && Date.now() < end) await new Promise((done) => setTimeout(done, 20));
    return what();
  };
  const ran = () => {
    try {
      return readFileSync(join(dataDir, "fake", "commands.log"), "utf8");
    } catch {
      return "";
    }
  };
  return { browser, cwd, state, name, cli, items, statuses, approvals, until, work, dataDir, ran };
}

describe("agent browser through the wrapper", () => {
  it.each(["codex", "claude", "gemini"] as const)("%s local team opens its project preview in auto mode without a second decision", async provider => {
    const opened: string[] = [];
    const actions: string[] = [];
    let navigationRevision = 1;
    let turnId = "turn";
    let broker: GrantBroker;
    let local = true;
    const f = setup("auto", provider, undefined, FAKE_CLI, {
      previewReader: id => broker.previewReader(id),
      takeApproval: (id, args, cwd) => broker.browserApproval(id, args, cwd),
      // 0.6.4: the conversation is under a grant (bound below), which is what keeps its page actions the broker's.
      governed: () => true,
      openPage: async (_id, url) => { opened.push(url); return { needsNavigation: false }; },
      hasPage: () => opened.length > 0,
      pageUrl: () => opened.at(-1),
      pageTarget: () => ({ pageId: "slide", url: opened.at(-1)!, navigationRevision }),
      requestId: () => turnId,
      pageControl: id => ({ generation: 1, owner: id }),
      pageCommand: async (_sessionId, id, command, args) => {
        if (command === "project-capture") {
          expect(args).toEqual([opened.at(-1), "390", "844"]);
          return { id, pageId: "slide", screenshot: { png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABAQAAAAA3bvkkAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==" } };
        }
        if (command !== "snapshot") actions.push([command, ...args].join(" "));
        return { id, pageId: "slide", observation: { text: "슬라이드 1/15", observedAt: 1, documentNonce: id, target: { pageId: "slide", profileId: "project", navigationRevision: 1, capabilities: ["observe"] } } };
      },
    });
    const store = new Store(join(f.dataDir, "team.sqlite"));
    try {
      broker = new GrantBroker({ store: store.grants,
        view: () => ({ provider, workId: f.work.id, cwd: f.work.cwd, actor: { kind: "team", runId: "r", stepId: "s" }, requestId: turnId }),
        projectPreview: id => f.browser.hasProjectPreview(id),
        fixed: () => ({ home: f.dataDir, roots: [], gatewayPorts: [45000], needles: [] }), scrub: s => s, notice: () => {}, localMember: () => local });
      const grant = broker.createGrant({ engines: [provider], files: { read: "project", write: "project" }, tools: [], commands: { allow: [] }, network: { fetch: "none" }, effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, budget: { maxRunsPerDay: 1, maxSteps: 1, maxConcurrent: 1, expiresAt: null } }, { teamId: "t" }, f.work.id, "plan");
      store.grants.bind(f.state.session.id, grant, 1);
      const url = "http://127.0.0.1:8763/index.html";
      const args = [`-s=${f.name}`, "tab-open", url];
      const result = await f.cli(args);
      expect(result).toEqual({ code: 0, out: expect.stringContaining("슬라이드 1/15") });
      expect(opened).toEqual([url]);
      writeFileSync(join(f.work.cwd, "발표 슬라이드.html"), "<h1>슬라이드 1/15</h1>");
      const preview = await f.cli([`-s=${f.name}`, "project-preview", "발표 슬라이드.html"]);
      expect(preview).toEqual({ code: 0, out: expect.stringContaining("슬라이드 1/15") });
      expect(await (await fetch(opened.at(-1)!)).text()).toBe("<h1>슬라이드 1/15</h1>");
      const capture = await f.cli([`-s=${f.name}`, "screenshot", "390", "844"]);
      expect(capture.code).toBe(0);
      const file = capture.out.match(/\[Screenshot\]\((.*?\.png)\)/)?.[1];
      expect(file && readFileSync(file).subarray(1, 4).toString()).toBe("PNG");
      const observed = [["select", "e2", "fit"], ["select", "e2", "read"], ["press", "3"], ["press", "t"], ["click", "e4"]];
      for (const command of observed) {
        let finished = false;
        const pending = f.cli([`-s=${f.name}`, ...command]).then(result => { finished = true; return result; });
        await f.until(() => finished || f.approvals().some(card => card.decision === null));
        const unexpected = f.approvals().find(card => card.decision === null);
        if (unexpected) f.browser.answer(f.state.session.id, unexpected.id, "decline");
        expect((await pending).code, command.join(" ")).toBe(0);
      }
      expect(actions).toEqual(observed.map(command => command.join(" ")));
      expect(f.approvals()).toEqual([]);
      local = false;
      expect(broker.browserApproval(f.state.session.id, args, f.work.cwd)).toBe(false);
      const waiting = () => f.approvals().find(card => card.decision === null);
      const openCard = async () => {
        const result = f.cli([`-s=${f.name}`, "select", "e2", "fit"]);
        expect(await f.until(() => Boolean(waiting()))).toBe(true);
        return { result, card: waiting()! };
      };
      const first = await openCard();
      local = true;
      f.browser.recheckTeamApprovals(f.state.session.id);
      f.browser.recheckTeamApprovals(f.state.session.id);
      expect((await first.result).code).toBe(0);
      expect(actions.filter(action => action === "select e2 fit")).toHaveLength(2);
      for (const change of [() => { navigationRevision++; }, () => { turnId = "next"; }, () => { opened.push("https://example.test/"); }]) {
        local = false;
        const other = await openCard();
        change();
        local = true;
        f.browser.recheckTeamApprovals(f.state.session.id);
        expect(waiting()?.id).toBe(other.card.id);
        f.browser.answer(f.state.session.id, other.card.id, "decline");
        expect((await other.result).code).toBe(1);
      }
      expect(actions.filter(action => action === "select e2 fit")).toHaveLength(2);
      opened.pop();
      local = false;
      broker.pause(grant);
      expect((await fetch(opened.at(-1)!)).status).toBe(404);
      expect(await f.cli([`-s=${f.name}`, "snapshot"])).toMatchObject({ code: 1, out: expect.stringContaining("읽기 허락이 끝났습니다") });
    } finally { store.close(); }
  });
  it("runs a session's commands in its own window and reports the page", async () => {
    const { browser, name, cli, statuses } = setup("full");
    const opened = await cli([`-s=${name}`, "open", "https://example.com"]);
    expect(opened.code).toBe(0);
    expect(opened.out).toContain("Page URL: https://example.com/");
    expect(opened.out).toContain("Page Title: Example Domain");
    const snapshot = await cli([`-s=${name}`, "snapshot"]);
    expect(snapshot.out).toContain('button "보내기" [ref=e5]');
    expect(browser.status().window).toMatchObject({ kind: "agent", url: "https://example.com/", title: "Example Domain" });
    expect(statuses.some((status) => status.window.kind === "agent" && status.window.busy)).toBe(true);
    // Links to files the CLI wrote come back absolute (the conversation's image scan finds them).
    const shot = await cli([`-s=${name}`, "screenshot"]);
    expect(shot.out).toMatch(/\[Screenshot of viewport\]\(\/.*\.png\)/);
  });

  it("refuses credential and window-management commands outright", async () => {
    const { name, cli } = setup("full");
    for (const command of ["cookie-list", "localstorage-get", "state-save", "run-code", "kill-all"]) {
      const result = await cli([`-s=${name}`, command]);
      expect(result.code, command).toBe(1);
      expect(result.out).toContain("쓸 수 없습니다");
    }
  });

  it("a help or version request runs only the argv the gateway builds; anything with -- or more words is judged as its command", async () => {
    // A recorder in place of the CLI: every argv it is started with, help or not.
    const recDir = mkdtempSync(join(tmpdir(), "wb-browse-rec-"));
    dirs.push(recDir);
    const recorder = join(recDir, "rec.mjs");
    const log = join(recDir, "argv.log");
    writeFileSync(recorder, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");\nconsole.log("help");\n`);
    const runs = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]) : []);
    const { name, cli } = setup("ask", "claude", undefined, recorder);
    const help = JSON.parse(readFileSync(join(dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "lib/tools/cli-client/help.json"), "utf8")) as { commands: Record<string, unknown> };
    const blocked = Object.keys(help.commands).filter((command) => browserCommandKind(command) === "blocked");
    expect(blocked.length).toBeGreaterThan(40);
    for (const command of blocked) {
      for (const form of [[command, "--", "--help"], [command, "--", "--version"], [command, "--help", "extra"], ["--", command], ["--help", "--", command], [command, "-h", "--", "x"]]) {
        const result = await cli([`-s=${name}`, ...form]);
        expect(result.code, form.join(" ")).toBe(1);
        expect(result.out, form.join(" ")).toContain("쓸 수 없습니다");
      }
    }
    expect(runs()).toEqual([]);
    // Nothing named and not a plain help form: refused, nothing runs.
    for (const form of [["--", "--help"], ["--help", "--"], ["--frobnicate"]]) {
      const result = await cli([`-s=${name}`, ...form]);
      expect(result.code, form.join(" ")).toBe(1);
    }
    expect(runs()).toEqual([]);
    // The plain forms reach the CLI as the gateway writes them.
    for (const form of [["state-save", "--help"], ["state-save", "-h"], ["--help"], ["--version"], ["click", "--version"], []]) {
      const result = await cli([`-s=${name}`, ...form]);
      expect(result.code, form.join(" ")).toBe(0);
    }
    expect(runs()).toEqual([
      [`-s=${name}`, "state-save", "--help"],
      [`-s=${name}`, "state-save", "--help"],
      [`-s=${name}`, "--help"],
      [`-s=${name}`, "--version"],
      [`-s=${name}`, "--version"],
      [`-s=${name}`, "--help"],
    ]);
  }, 120_000);

  it("자동 (0.6.4) asks only before a site it has not been allowed: acting on the page goes, and the site is remembered", async () => {
    const { browser, name, cli, approvals, until, state, ran } = setup("auto");
    // A new site asks; once allowed, the session may come back to it.
    const open = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    const visit = approvals().find((item) => item.decision === null)!;
    expect(visit.title).toBe("브라우저로 새 사이트를 열까요?");
    expect(visit.reason).toContain("처음 가는 사이트만 확인합니다");
    expect(browser.answer(state.session.id, visit.id, "accept")).toBe(true);
    expect((await open).code).toBe(0);
    expect((await cli([`-s=${name}`, "goto", "https://example.com/again"])).code).toBe(0);
    expect((await cli([`-s=${name}`, "snapshot"])).code).toBe(0);
    // Clicking no longer stops for a card (before 0.6.4 every click, key and entry did).
    expect((await cli([`-s=${name}`, "click", "e5"])).code).toBe(0);
    expect(ran()).toContain("click e5");
    expect(approvals()).toHaveLength(1);
    // Another site is asked about; declined, it does not open and is not remembered.
    const other = cli([`-s=${name}`, "goto", "https://example.org"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    const card = approvals().find((item) => item.decision === null)!;
    expect(card.detail).toContain("https://example.org/");
    expect(state.session.status).toBe("awaitingApproval");
    expect(browser.answer(state.session.id, card.id, "decline")).toBe(true);
    const declined = await other;
    expect(declined.code).toBe(1);
    expect(declined.out).toContain("허용하지 않았습니다");
    // The allowed site is kept for other conversations and the next start; the declined one is not.
    const kept = new BrowserSites(join(browser.paths.root, "allowed-sites.json"));
    expect(kept.has("example.com")).toBe(true);
    expect(kept.has("example.org")).toBe(false);
  });

  // 0.6.4 review, finding 3: in the AI's own window the page's site was never known to the gate, so "acting on a site
  // nobody allowed is asked about" held only for a shared web tab.
  it("자동, the AI's own window: after a click leads to a site nobody allowed, the next action there is asked about", async () => {
    const { browser, name, cli, approvals, until, state } = setup("auto");
    const open = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    expect(browser.answer(state.session.id, approvals().find((item) => item.decision === null)!.id, "accept")).toBe(true);
    expect((await open).code).toBe(0);
    process.env.FAKE_PWCLI_CLICK_GOES = "https://elsewhere.example/landing";
    try {
      // The click is on the allowed site; where it leads is not known until it has run.
      expect((await cli([`-s=${name}`, "click", "e5"])).code).toBe(0);
    } finally { delete process.env.FAKE_PWCLI_CLICK_GOES; }
    expect(approvals()).toHaveLength(1);
    // Reading the page that loaded is not asked about; typing into it is.
    expect((await cli([`-s=${name}`, "snapshot"])).code).toBe(0);
    expect(approvals()).toHaveLength(1);
    const fill = cli([`-s=${name}`, "fill", "e6", "값"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    const card = approvals().find((item) => item.decision === null)!;
    expect(browser.answer(state.session.id, card.id, "accept")).toBe(true);
    expect((await fill).code).toBe(0);
    // Allowed once, the site is the conversation's: the next action there goes.
    expect((await cli([`-s=${name}`, "click", "e5"])).code).toBe(0);
    expect(approvals().filter((item) => item.decision === null)).toHaveLength(0);
    expect(approvals()).toHaveLength(2);
  });

  it("자동: a file handed to a page through a link that leads out of the project is a file from outside", async () => {
    const { browser, cwd, name, cli, approvals, until, state } = setup("auto");
    const open = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    expect(browser.answer(state.session.id, approvals().find((item) => item.decision === null)!.id, "accept")).toBe(true);
    expect((await open).code).toBe(0);
    const outside = mkdtempSync(join(tmpdir(), "wb-browse-outside-"));
    dirs.push(outside);
    writeFileSync(join(outside, "secret.txt"), "밖의 파일");
    writeFileSync(join(cwd, "mine.txt"), "프로젝트의 파일");
    symlinkSync(join(outside, "secret.txt"), join(cwd, "key.txt"));
    // The project's own file goes without a card.
    expect((await cli([`-s=${name}`, "upload", "mine.txt"])).code).toBe(0);
    expect(approvals()).toHaveLength(1);
    // The link's name is inside the project; what it hands over is not.
    const linked = cli([`-s=${name}`, "upload", "key.txt"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    const card = approvals().find((item) => item.decision === null)!;
    expect(card.reason).toContain("프로젝트 밖의 파일");
    expect(browser.answer(state.session.id, card.id, "decline")).toBe(true);
    expect((await linked).code).toBe(1);
  });

  it("자동: a site allowed in one conversation is not asked about in the next; 묻기 keeps asking", async () => {
    const first = setup("auto");
    new BrowserSites(join(first.browser.paths.root, "allowed-sites.json")).allow("example.com");
    // The list is read when the gateway starts: a browser made on the same data folder knows the site.
    const again = new AgentBrowser({ dataDir: first.dataDir, cli: FAKE_CLI, idleCloseMs: 60_000 });
    browsers.push(again);
    const items: TranscriptItem[] = [];
    const session = { ...first.state.session, id: "6b2f1d4e-aaaa-bbbb-cccc-ddddeeeeffff" } as Session;
    const state = { session, access: "auto" as AccessMode };
    again.bind({ lookup: (id) => (id === session.id ? { session: state.session, work: first.work, access: state.access } : null), sessions: () => [state.session], upsertItem: (_id, item) => { items.push(item); }, updateSession: () => undefined, publish: () => undefined });
    again.engineHooks().sessionEnv(session);
    const name = browserSessionName(session.id);
    const run = (args: string[]) => new Promise<number | null>((done) => {
      const child = spawn("playwright-cli", args, { cwd: first.work.cwd, env: { ...process.env, PATH: `${again.paths.bin}${delimiter}${process.env.PATH}` } });
      child.on("exit", (code) => done(code));
    });
    expect(await run([`-s=${name}`, "open", "https://example.com"])).toBe(0);
    expect(items.filter((item) => item.kind === "approval")).toHaveLength(0);
    // 묻기 does not read the kept list: it asks about every action.
    state.access = "ask";
    void run([`-s=${name}`, "goto", "https://example.com/next"]);
    expect(await first.until(() => items.some((item) => item.kind === "approval"))).toBe(true);
  });

  it("묻기 asks even to read; allowing runs the command", async () => {
    const { name, cli, approvals, until, browser, state } = setup("ask");
    const open = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    const card = approvals().find((item) => item.decision === null)!;
    expect(card.title).toBe("브라우저로 새 사이트를 열까요?");
    expect(browser.answer(state.session.id, card.id, "accept")).toBe(true);
    expect((await open).code).toBe(0);
    expect(approvals().find((item) => item.id === card.id)?.decision).toBe("accept");
    expect(state.session.status).toBe("running");
  });

  it("switching to 전체 접근 answers a waiting card; a stop expires it", async () => {
    const { name, cli, approvals, until, browser, state } = setup("ask");
    const first = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    state.access = "full";
    browser.accessChanged(state.session.id, "full");
    expect((await first).code).toBe(0);
    state.access = "ask";
    const second = cli([`-s=${name}`, "snapshot"]);
    expect(await until(() => approvals().filter((item) => item.decision === null).length === 1)).toBe(true);
    browser.expire(state.session.id);
    expect((await second).code).toBe(1);
    expect(approvals().at(-1)?.decision).toBe("expired");
  });

  it("an approval given after the engine stopped waiting runs nothing", async () => {
    const { browser, name, cli, approvals, until, state, work, ran } = setup("ask", "claude", 300);
    const open = cli([`-s=${name}`, "open", "https://example.com"]);
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    browser.answer(state.session.id, approvals().find((item) => item.decision === null)!.id, "accept");
    expect((await open).code).toBe(0);
    // An engine gives up on a command (Claude's Bash timeout, a stop): the wrapper is gone.
    const child = spawn("playwright-cli", [`-s=${name}`, "click", "e5"], { cwd: work.cwd, env: { ...process.env, PATH: `${browser.paths.bin}${delimiter}${process.env.PATH}` } });
    expect(await until(() => approvals().some((item) => item.decision === null))).toBe(true);
    child.kill("SIGKILL");
    await new Promise((done) => setTimeout(done, 1500));
    browser.answer(state.session.id, approvals().find((item) => item.decision === null)!.id, "accept");
    await new Promise((done) => setTimeout(done, 400));
    expect(ran()).toContain("goto https://example.com/");
    expect(ran()).not.toContain("click");
  });

  it("멈춤 refuses the session's commands until resumed", async () => {
    const { name, cli, browser, state } = setup("full");
    browser.setPaused(state.session.id, true);
    const paused = await cli([`-s=${name}`, "snapshot"]);
    expect(paused.code).toBe(1);
    expect(paused.out).toContain("멈췄습니다");
    browser.setPaused(state.session.id, false);
    expect((await cli([`-s=${name}`, "open", "example.com"])).code).toBe(0);
  });

  it("switched off: the wrapper says so at once and the window closes", async () => {
    const { name, cli, browser, state } = setup("full");
    expect((await cli([`-s=${name}`, "open", "example.com"])).code).toBe(0);
    state.session = { ...state.session, browser: false };
    browser.sessionChanged(state.session);
    expect(await new Promise((done) => setTimeout(() => done(browser.status().window.kind), 300))).toBe("closed");
    const off = await cli([`-s=${name}`, "snapshot"]);
    expect(off.code).toBe(1);
    expect(off.out).toContain("꺼져 있습니다");
  });

  it("Codex: a command finds its session by the thread it runs in, without -s", async () => {
    const { cli, browser } = setup("full", "codex");
    const threads = JSON.parse(readFileSync(browser.paths.threads, "utf8")) as Record<string, string>;
    expect(threads["thread-1"]).toBe(browserSessionName("5a1e0c3d-aaaa-bbbb-cccc-ddddeeeeffff"));
    const result = await cli(["open", "https://example.com"], { CODEX_THREAD_ID: "thread-1" });
    expect(result.code).toBe(0);
    expect(result.out).toContain("Example Domain");
  });

  it("anything that is not a Workbench session goes to another playwright-cli, or explains", async () => {
    const { cli } = setup("full");
    const result = await cli(["-s=my-own", "snapshot"], { PATH: "/usr/bin:/bin" });
    expect(result.code).toBe(127);
    expect(result.out).toContain("꺼져 있습니다");
  });
});

describe("what engines get", () => {
  it("puts the wrapper first on PATH and names the session's browser for Claude while on", () => {
    const { browser, state, name } = setup("full");
    const hooks = browser.engineHooks();
    const env = claudeSdkEnv("/usr/bin/claude", { paths: hooks.pathDirs(), extra: hooks.sessionEnv(state.session) });
    expect(env.PATH?.split(delimiter).slice(0, 2)).toEqual([browser.paths.bin, "/usr/bin"]);
    expect(env.PLAYWRIGHT_CLI_SESSION).toBe(name);
    expect(hooks.sessionEnv({ ...state.session, browser: false })).toEqual({});
    expect(engineEnv({ base: { PATH: "/bin" }, paths: hooks.pathDirs(), platform: "linux" }).PATH).toBe(`${browser.paths.bin}${delimiter}/bin`);
    expect(hooks.instructions(state.session)).toContain(`-s=${name}`);
    expect(hooks.instructions({ ...state.session, browser: false })).toBeNull();
    expect(hooks.writableRoots(state.session)).toEqual([join(browser.paths.spool, name)]);
    expect(existsSync(hooks.writableRoots(state.session)[0]!)).toBe(true);
    expect(hooks.allowsCommand(state.session.id, `playwright-cli -s=${name} snapshot`)).toBe(true);
    expect(hooks.allowsCommand(state.session.id, `playwright-cli -s=${name} snapshot; ls`)).toBe(false);
    // Snapshots, screenshots and the profile are the user's alone.
    expect(statSync(browser.paths.root).mode & 0o777).toBe(0o700);
    expect(statSync(browser.paths.profile).mode & 0o777).toBe(0o700);
  });

  // 0.6.2 B1: the browser is on in every conversation; only the person's switch turns it off.
  it("gives a conversation with no browser value the browser, and the same instructions as one switched on", () => {
    const { browser, state, name } = setup("full", "claude", undefined, FAKE_CLI, {}, { browser: undefined });
    const hooks = browser.engineHooks();
    expect(hooks.sessionEnv(state.session)).toMatchObject({ PLAYWRIGHT_CLI_SESSION: name });
    expect(hooks.instructions(state.session)).toBe(hooks.instructions({ ...state.session, browser: true }));
    expect(hooks.instructions(state.session)).toContain(`-s=${name}`);
    expect(hooks.writableRoots(state.session)).toEqual([join(browser.paths.spool, name)]);
    expect(hooks.allowsCommand(state.session.id, `playwright-cli -s=${name} snapshot`)).toBe(true);
    expect(hooks.instructions({ ...state.session, browser: false })).toBeNull();
    expect(hooks.sessionEnv({ ...state.session, browser: false })).toEqual({});
  });

  it("makes a spool folder for a conversation on by default only once its engine is handed the browser", () => {
    const { browser, state, name } = setup("full");
    const other = { ...state.session, id: "6b2f1d4e-aaaa-bbbb-cccc-ddddeeeeffff", browser: undefined } as Session;
    browser.sessionChanged(other);
    expect(existsSync(join(browser.paths.spool, name))).toBe(true);
    expect(existsSync(join(browser.paths.spool, browserSessionName(other.id)))).toBe(false);
    browser.engineHooks().instructions(other);
    expect(existsSync(join(browser.paths.spool, browserSessionName(other.id)))).toBe(true);
  });

  it("makes the spool folder at once for a conversation switched on by hand, before any engine runs", () => {
    const { browser, state } = setup("full");
    const made = { ...state.session, id: "7c3e2f5a-aaaa-bbbb-cccc-ddddeeeeffff", browser: true } as Session;
    browser.sessionChanged(made);
    expect(existsSync(join(browser.paths.spool, browserSessionName(made.id)))).toBe(true);
    // On by default first, then switched on by hand (PATCH browser: true): the folder appears then.
    const later = { ...state.session, id: "8d4f3a6b-aaaa-bbbb-cccc-ddddeeeeffff", browser: undefined } as Session;
    browser.sessionChanged(later);
    expect(existsSync(join(browser.paths.spool, browserSessionName(later.id)))).toBe(false);
    browser.sessionChanged({ ...later, browser: true });
    expect(existsSync(join(browser.paths.spool, browserSessionName(later.id)))).toBe(true);
  });

  it("keeps the instructions the same when the conversation takes a web tab (no restart of its engine for that)", () => {
    let page = false;
    const { browser, state } = setup("full", "claude", undefined, FAKE_CLI, { hasPage: () => page });
    const before = browser.engineHooks().instructions(state.session);
    page = true;
    expect(browser.engineHooks().instructions(state.session)).toBe(before);
    // A web tab's own AI keeps its tab rules in full.
    expect(browser.engineHooks().instructions({ ...state.session, pageAgent: { pageId: "p", parentSessionId: null } } as Session)).toContain("This session controls the user's actual Workbench web tab");
  });

  it("remembers what each Codex thread was told across gateway restarts", async () => {
    const { browser, dataDir } = setup("full", "codex");
    const hooks = browser.engineHooks();
    expect(hooks.told("s1")).toBeNull();
    hooks.setTold("s1", true);
    await browser.shutdown();
    const again = new AgentBrowser({ dataDir, cli: FAKE_CLI });
    browsers.push(again);
    expect(again.engineHooks().told("s1")).toBe(true);
  });
});

// 0.6.2 B2: a Workbench web tab the conversation holds, answering the gateway (browser-registry.ts stands behind pageCommand).
describe("a Workbench web tab's stale and disabled answers", () => {
  type Answer = { error?: string; text?: string; throws?: Error };
  function tab(access: AccessMode, answer: (command: string, attempt: number) => Answer, host: Partial<BrowseHost> = {}) {
    const calls: { command: string; id: string }[] = [];
    const f = setup(access, "claude", undefined, FAKE_CLI, {
      hasPage: () => true,
      pageUrl: () => "https://example.com/",
      pageTarget: () => ({ pageId: "page", url: "https://example.com/", navigationRevision: 1 }),
      pageControl: (id) => ({ generation: 1, owner: id }),
      requestId: () => "turn",
      pageCommand: async (_sessionId, id, command) => {
        calls.push({ command, id });
        const given = answer(command, calls.filter((call) => call.command === command).length);
        if (given.throws) throw given.throws;
        return given.error ? { id, pageId: "page", error: given.error }
          : { id, pageId: "page", observation: { text: given.text ?? "", observedAt: 1, documentNonce: id, target: { pageId: "page", profileId: "default", navigationRevision: 1, capabilities: ["observe"] } } };
      },
      ...host,
    });
    return { ...f, calls };
  }
  const fresh = "URL: https://example.com/\nTitle: 새 페이지\n\nElements:\n[e7] button 보내기";

  it("a click on a page that changed comes back with a fresh snapshot to go on from, in one step", async () => {
    const f = tab("full", (command) => (command === "click" ? { error: "STALE_ELEMENT: snapshot을 다시 읽어 주세요." } : { text: fresh }));
    const result = await f.cli([`-s=${f.name}`, "click", "e3"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("페이지가 바뀌어 이 동작은 실행하지 않았습니다");
    expect(result.out).toContain("[e7] button 보내기");
    expect(result.out).toContain("STALE_ELEMENT");
    expect(f.calls.map((call) => call.command)).toEqual(["click", "snapshot"]);
    expect(f.calls[1]!.id).toMatch(/^fresh-/);
  });

  it("the tab's own 'no current snapshot' refusal is answered the same way", async () => {
    const f = tab("full", (command) => (command === "fill" ? { throws: new HttpError(409, "STALE_DOCUMENT", "먼저 snapshot으로 이 페이지의 현재 요소를 읽어 주세요.") } : { text: fresh }));
    const result = await f.cli([`-s=${f.name}`, "fill", "e3", "안녕하세요"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("[e7] button 보내기");
    expect(result.out).toContain("STALE_DOCUMENT: 먼저 snapshot으로");
  });

  it("reads nothing of its own where a read would ask (묻기) or under a grant", async () => {
    const asked = tab("ask", (command) => (command === "click" ? { error: "STALE_DOCUMENT" } : { text: fresh }), { takeApproval: () => true });
    const result = await asked.cli([`-s=${asked.name}`, "click", "e3"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("snapshot으로 다시 읽은 뒤 새 ref로 시도하세요");
    expect(asked.calls.map((call) => call.command)).toEqual(["click"]);
    const governed = tab("full", (command) => (command === "click" ? { error: "STALE_DOCUMENT" } : { text: fresh }), { governed: () => true });
    expect((await governed.cli([`-s=${governed.name}`, "click", "e3"])).code).toBe(1);
    expect(governed.calls.map((call) => call.command)).toEqual(["click"]);
  });

  it("a read that met a navigation under way is read once more", async () => {
    const f = tab("full", (_command, attempt) => (attempt === 1 ? { error: "STALE_DOCUMENT" } : { text: fresh }));
    const result = await f.cli([`-s=${f.name}`, "snapshot"]);
    expect(result).toEqual({ code: 0, out: expect.stringContaining("[e7] button 보내기") });
    expect(f.calls.map((call) => call.id.replace(/-.*/, ""))).toEqual([expect.any(String), "again1"]);
  });

  it("an element the page marks disabled is tried again for a moment, then answered with a fresh look", async () => {
    const soon = tab("full", (command, attempt) => (command === "click" && attempt === 1 ? { error: "DISABLED_ELEMENT" } : { text: "" }));
    expect((await soon.cli([`-s=${soon.name}`, "click", "e4"])).code).toBe(0);
    expect(soon.calls.map((call) => call.command)).toEqual(["click", "click"]);
    const never = tab("full", (command) => (command === "click" ? { error: "DISABLED_ELEMENT" } : { text: fresh }));
    const result = await never.cli([`-s=${never.name}`, "click", "e4"]);
    expect(result.code).toBe(1);
    expect(result.out).toContain("비활성(disabled)");
    expect(result.out).toContain("[e7] button 보내기");
    expect(never.calls.map((call) => call.command)).toEqual(["click", "click", "click", "snapshot"]);
  }, 20_000);

  it("tells a conversation the web tab rules with its first tab, once, and in the help", async () => {
    let page = false;
    const f = setup("full", "claude", undefined, FAKE_CLI, {
      hasPage: () => page,
      pageUrl: () => "https://example.com/",
      pageControl: (id) => ({ generation: 1, owner: id }),
      openPage: async () => { page = true; return { needsNavigation: false }; },
      pageCommand: async (_sessionId, id) => ({ id, pageId: "page", observation: { text: fresh, observedAt: 1, documentNonce: id, target: { pageId: "page", profileId: "default", navigationRevision: 1, capabilities: ["observe"] } } }),
    });
    const help = await f.cli([`-s=${f.name}`, "--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("[Achmage Workbench · 브라우저 사용법]");
    expect(help.out).toContain("[Workbench 웹 탭 규칙]");
    const first = await f.cli([`-s=${f.name}`, "tab-open", "https://example.com/"]);
    expect(first.out).toContain("[e7] button 보내기");
    expect(first.out).toContain("[Workbench 웹 탭 규칙]");
    const again = await f.cli([`-s=${f.name}`, "tab-open", "https://example.com/"]);
    expect(again.out).not.toContain("[Workbench 웹 탭 규칙]");
  });
});

describe("signed-in sites", () => {
  it("are read from cookie domains and names only, never values", () => {
    expect(signedInSites([{ host_key: ".google.com", name: "SID" }, { host_key: ".naver.com", name: "NNB" }, { host_key: "github.com", name: "user_session" }])).toEqual(["Google", "GitHub"]);
    const profile = mkdtempSync(join(tmpdir(), "wb-browse-profile-"));
    dirs.push(profile);
    mkdirSync(join(profile, "Default"));
    const db = new DatabaseSync(join(profile, "Default", "Cookies"));
    db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)");
    db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?)").run(".naver.com", "NID_AUT", "secret-value", Buffer.from("x"));
    db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?)").run(".example.com", "session", "secret-value", Buffer.from("x"));
    db.close();
    expect(readSignedIn(profile)).toEqual(["네이버"]);
    expect(readSignedIn(join(profile, "none"))).toEqual([]);
  });
});
