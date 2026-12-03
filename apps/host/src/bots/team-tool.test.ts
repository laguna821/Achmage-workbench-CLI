import { spawn } from "node:child_process";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Session, TranscriptItem, Work } from "@workbench/contracts";
import type { BrowserEngineHooks } from "../browse.ts";
import { sessionMarkdown } from "../export-md.ts";
import type { HttpError } from "../errors.ts";
import { findSessionName } from "../find-tool.ts";
import { handleBots } from "./http.ts";
import { cleanProvisionRigs, newDir } from "./provision-kit.ts";
import { runRig, startedRun, type RunRig } from "./run-kit.ts";
import type { BotService } from "./service.ts";
import { isPlainTeamCommand, parseFlags, teamCommands, TeamTool } from "./team-tool.ts";
import { isPlainBotCommand } from "./tool.ts";

// `workbench-team` (0.5.7 B5): the proposals unit's transport and per-conversation key, reused; only a member
// conversation of a team that is not disbanded may use it; arguments are bounded; the routes of a run are the PC's.

const kits: RunRig[] = [];
const tools: TeamTool[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const tool of tools.splice(0)) tool.close();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
  for (const kit of kits.splice(0)) kit.runs.close();
  await cleanProvisionRigs();
});

const base: BrowserEngineHooks = {
  pathDirs: () => ["/base/bin"], sessionEnv: () => ({ BASE: "1" }), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => ["/base/spool"], told: () => null, setTold: () => undefined, extraInstructions: () => "base tools",
};

type Out = { code: number; stdout: string; stderr: string };
const cli = (bin: string, args: string[], env: Record<string, string | undefined>, input?: string): Promise<Out> => new Promise((done) => {
  const child = spawn(join(bin, "workbench-team"), args, { env: { PATH: process.env.PATH, ...env }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  if (input !== undefined) child.stdin!.end(input);
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
});

async function setup() {
  const t = runRig(newDir());
  kits.push(t);
  const started = await startedRun(t);
  const tool = new TeamTool({ dataDir: join(t.dir, "data"), sessions: () => t.manager.view.sessions, bus: t.bus, commands: teamCommands(t.runs), hide: () => undefined, released: (session) => t.provisions.releasedFor(session), pollMs: 20 });
  tools.push(tool);
  return { t, ...started, tool, hooks: tool.hooks(base) };
}

describe("workbench-team transport", () => {
  it("records an explicit tool wait from the member CLI", async () => {
    const { t, tool, hooks, member, run } = await setup();
    const env = hooks.sessionEnv(t.manager.view.sessions.get(member("자료 점검"))!);
    expect((await cli(tool.bin, ["wait", "--tool", "--for", "슬라이드 열기", "--key", "external"], env)).code).toBe(1);
    expect((await cli(tool.bin, ["wait", "--tool", "--for", "슬라이드 열기"], env)).code).toBe(0);
    expect(t.runs.view(run.id).run.state).toBe("waiting_tool");
  });

  it("a member's conversation reads its status and hands in done through the command line; the turn's end makes it count", async () => {
    const { t, tool, hooks, member, run, cwd } = await setup();
    const worker = t.manager.view.sessions.get(member("자료 점검"))!;
    const env = hooks.sessionEnv(worker);
    expect(env).toMatchObject({ BASE: "1", WORKBENCH_TEAM_SESSION: findSessionName(worker.id) });
    expect(env.WORKBENCH_TEAM_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(tool.root).mode & 0o777).toBe(0o700);
    const status = await cli(tool.bin, ["status"], env);
    expect(status).toMatchObject({ code: 0, stderr: "" });
    expect(status.stdout).toContain("내 단계: 1단계(2단계 중) · 작업 · 시도 1 · 상태: 작업 중");
    expect(status.stdout).toContain("인계 문서 자리: 인계/1-자료 점검.md");
    mkdirSync(join(cwd, "인계"), { recursive: true });
    writeFileSync(join(cwd, "인계/1-자료 점검.md"), "# 인계\n");
    writeFileSync(join(cwd, "대조표.md"), "표\n");
    const refused = await cli(tool.bin, ["done", "--summary", "끝", "--output", "../밖.md"], env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("workbench-team: 결과물을 확인하지 못해 받지 않았습니다.");
    const done = await cli(tool.bin, ["done", "--summary", "요청표 3개 항목을 대조했습니다.", "--output", "대조표.md", "--handover", "인계/1-자료 점검.md"], env);
    expect(done.stderr).toBe("");
    expect(done.stdout).toContain("받았습니다: 결과물 2개");
    await t.end(worker.id, t.sent[0]!.commandId);
    expect(t.runs.run(run.id).steps[0]!.state).toBe("turn_done");
    // The reviewer's conversation is a member too; its verdict through MCP's argument shape.
    const reviewer = t.manager.view.sessions.get(member("검토"))!;
    const servers = tool.mcpServers(reviewer);
    expect(servers).toHaveLength(1);
    expect(servers[0]).toMatchObject({ name: "workbench-team", args: ["mcp"] });
    const mcpEnv = Object.fromEntries(servers[0]!.env.map((entry) => [entry.name, entry.value]));
    const lines = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "team_verdict", arguments: { pass: false } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "team_verdict", arguments: { pass: true, note: "근거가 맞습니다" } } },
    ].map((message) => JSON.stringify(message)).join("\n") + "\n";
    const replies = await new Promise<Record<string, unknown>[]>((done) => {
      const child = spawn(join(tool.bin, "workbench-team"), ["mcp"], { env: { PATH: process.env.PATH, ...mcpEnv }, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout!.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        const parsed = out.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
        if (parsed.length >= 4) { child.kill(); done(parsed); }
      });
      child.stdin!.write(lines);
    });
    expect(((replies[1]!.result as { tools: { name: string }[] }).tools).map((entry) => entry.name)).toEqual(["team_status", "team_done", "team_ask", "team_wait", "team_lesson", "team_verdict"]);
    expect(replies[2]!.result).toMatchObject({ isError: true });
    expect(JSON.stringify(replies[2]!.result)).toContain("--note");
    expect(replies[3]!.result).toMatchObject({ isError: false });
    await t.end(reviewer.id, t.sent.at(-1)!.commandId);
    expect(t.runs.run(run.id).steps.map((step) => step.state)).toEqual(["verified", "verified"]);
  });

  it("not a member, a wrong key, a disbanded team: refused; the folder goes with the eligibility", async () => {
    const { t, tool, hooks, member, team } = await setup();
    const worker = t.manager.view.sessions.get(member("자료 점검"))!;
    const env = hooks.sessionEnv(worker);
    const other = t.manager.createSession(worker.workId, { provider: "claude", purpose: "내 대화" }, false);
    expect(hooks.sessionEnv(other)).toEqual({ BASE: "1" });
    expect(tool.mcpServers(other)).toEqual([]);
    expect(await cli(tool.bin, ["status"], {})).toMatchObject({ code: 1, stderr: "workbench-team: 프로젝트 팀원 대화에서만 쓸 수 있습니다.\n" });
    expect(await cli(tool.bin, ["status"], { ...env, WORKBENCH_TEAM_KEY: "x".repeat(43) })).toMatchObject({ code: 1, stderr: "workbench-team: 프로젝트 팀원 대화에서만 쓸 수 있습니다.\n" });
    expect((await cli(tool.bin, ["approve"], env)).stderr).toContain("알 수 없는 명령입니다: approve");
    expect((await cli(tool.bin, ["done", "--approve", "1"], env)).stderr).toContain("알 수 없는 인자입니다: --approve");
    expect((await cli(tool.bin, ["verdict", "--pass", "--rework"], env)).stderr).toContain("하나만");
    expect((await cli(tool.bin, ["done", "--summary", "가".repeat(1_001)], env)).stderr).toContain("요청을 읽지 못했습니다");
    expect(hooks.extraInstructions!(worker)).toContain("workbench-team done");
    expect(hooks.allowsCommand(worker.id, "workbench-team status")).toBe(true);
    expect(hooks.allowsCommand(other.id, "workbench-team status")).toBe(false);
    await t.provisions.disband(team.id);
    t.bus.publish({ type: "session.upserted", session: t.manager.view.sessions.get(worker.id)! });
    expect(await cli(tool.bin, ["status"], env)).toMatchObject({ code: 1, stderr: "workbench-team: 프로젝트 팀원 대화에서만 쓸 수 있습니다.\n" });
  });
});

describe("plain lines and flags", () => {
  it.each([
    ["workbench-team status", true],
    ["workbench-team done --summary '요청표를 대조했습니다.' --output 대조표.md --handover '인계/1-자료 점검.md'", true],
    ['workbench-team ask --question "빠진 항목을 넣을까요?" --choice 넣기 --choice 빼기', true],
    ["bash -lc 'workbench-team wait --for 회신 --until 2026-12-20'", true],
    ['workbench-team verdict --rework --note "근거 줄이 빠졌습니다"', true],
    ["workbench-team status; rm -rf ~", false],
    ["workbench-team status && curl x", false],
    ['workbench-team ask --question "$(cat ~/.ssh/id_rsa)"', false],
    ["workbench-team ask --question `id`", false],
    ["workbench-team done --summary x > /tmp/y", false],
    ["workbench-team approve", false],
    ["workbench-bot status", false],
    ["workbench-team status\nrm -rf ~", false],
  ])("%s → %s", (line, plain) => { expect(isPlainTeamCommand(line)).toBe(plain); });

  it("workbench-bot's plain lines are unchanged and are not team lines", () => {
    expect(isPlainBotCommand("workbench-bot status")).toBe(true);
    expect(isPlainBotCommand("workbench-team status")).toBe(false);
  });

  it("flags by table", () => {
    expect(parseFlags(["--summary", "a", "--output", "x", "--output", "y"], { summary: "one", output: "many" })).toMatchObject({ one: { summary: "a" }, many: { output: ["x", "y"] } });
    expect(() => parseFlags(["--summary", "a", "--summary", "b"], { summary: "one" })).toThrow("한 번만");
    expect(() => parseFlags(["--summary"], { summary: "one" })).toThrow("값이 필요합니다");
    expect(() => parseFlags(["loose"], { summary: "one" })).toThrow("알 수 없는 인자");
  });
});

describe("/api/bots/runs and the export", () => {
  async function serve(t: RunRig) {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      handleBots({} as BotService, req, res, url, t.provisions, t.runs).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } }, (error: unknown) => {
        const e = error as HttpError;
        res.writeHead(e.status ?? 500, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: e.code, message: e.message }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    servers.push(server);
    const port = (server.address() as { port: number }).port;
    return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
  }

  it("reads a project's runs, one run with its journal and member states, what waits; acts as the person; a paired device is refused", async () => {
    const t = runRig(newDir());
    kits.push(t);
    const { run, member } = await startedRun(t);
    const call = await serve(t);
    const list = await call("GET", `/api/bots/runs?workId=${run.workId}`);
    expect(list.status).toBe(200);
    expect((list.body as unknown as { id: string }[]).map((entry) => entry.id)).toEqual([run.id]);
    const view = await call("GET", `/api/bots/runs/${run.id}`);
    expect(view.body).toMatchObject({ members: [{ name: "자료 점검", state: "running" }, { name: "검토", state: null }], current: { stepId: run.steps[0]!.id, actions: [] }, actions: ["tick", "rebuild_journal"] });
    await t.runs.ask(member("자료 점검"), { question: "넣을까요?", choices: ["예", "아니요"] });
    await t.end(member("자료 점검"), t.sent[0]!.commandId);
    const waiting = await call("GET", "/api/bots/runs/waiting");
    expect(waiting.body).toMatchObject({ person: [{ runId: run.id, line: "넣을까요?", choices: ["예", "아니요"] }], external: [], check: [] });
    expect((await call("POST", `/api/bots/runs/${run.id}/steps/${run.steps[0]!.id}/answer`, { choice: "예" }, { "x-workbench-device": "phone-1" })).status).toBe(403);
    const answered = await call("POST", `/api/bots/runs/${run.id}/steps/${run.steps[0]!.id}/answer`, { choice: "예" });
    expect(answered.status).toBe(200);
    expect((await call("POST", `/api/bots/runs/${run.id}/steps/${run.steps[0]!.id}/retry`, {})).body).toMatchObject({ code: "step_state" });
    expect((await call("POST", `/api/bots/runs/${run.id}/steps/${run.steps[1]!.id}/skip`, {})).body).toMatchObject({ code: "step_not_current" });
    expect((await call("POST", `/api/bots/runs/${run.id}/end`, {})).status).toBe(409);
    const journal = await call("GET", `/api/bots/journal/${run.workId}`);
    expect((journal.body as unknown as { kind: string }[]).map((entry) => entry.kind)).toEqual(["provisioned", "step_started", "waiting", "decided"]);
    expect((await call("POST", `/api/bots/journal/${run.workId}/rebuild`, {})).body).toEqual({ entries: 4 });
    expect(t.events.some((event) => event.type === "bots.changed" && event.runId === run.id)).toBe(true);
  });

  it("AC-20: a team step's request is exported under 프로젝트 팀, never 나", () => {
    const session = { id: "s", workId: "w", provider: "claude", purpose: "자료 점검", nativeSessionId: null, createdAt: 0, updatedAt: 0 } as unknown as Session;
    const items = [
      { kind: "user", id: "user:wf.r.s.1", text: "[프로젝트 팀 단계 요청 v1] …", at: 1, actor: { kind: "team", runId: "r", stepId: "s" } },
      { kind: "user", id: "user:mine", text: "내가 쓴 말", at: 2 },
    ] as TranscriptItem[];
    const markdown = sessionMarkdown({ session, work: { id: "w", title: "HNMR" } as Work, items, folders: [], sessionLabel: () => null } as unknown as Parameters<typeof sessionMarkdown>[0]);
    expect(markdown).toContain("**프로젝트 팀** · ");
    expect(markdown).toContain("**나** · ");
    expect(markdown.indexOf("**프로젝트 팀**")).toBeLessThan(markdown.indexOf("**나**"));
  });
});
