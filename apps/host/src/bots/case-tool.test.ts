import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserEngineHooks } from "../browse.ts";
import { scopedEvent, scopedRoute } from "../devices/scope.ts";
import type { HttpError } from "../errors.ts";
import { findSessionName } from "../find-tool.ts";
import { expertCommands } from "./case-tool.ts";
import { EXPERT_TOOL_INSTRUCTIONS } from "./case-text.ts";
import { caseKit, cleanCaseKits, type CaseKit } from "./case-kit.ts";
import { handleBots } from "./http.ts";
import type { BotService } from "./service.ts";
import { BotTool, botCommands, isPlainBotCommand } from "./tool.ts";

// `workbench-bot` for experts (0.5.7 D1): the creator's transport and key, one command table where each command names
// the kinds of conversation that may use it; `case file` (flags, standard input, --file, MCP), `remember`, `status`.
// No tool path accepts, links, merges or closes a case; the routes are the person's (a phone reads, snoozes, dismisses).

const tools: BotTool[] = [];
afterEach(async () => { for (const tool of tools.splice(0)) tool.close(); await cleanCaseKits(); });

const base: BrowserEngineHooks = {
  pathDirs: () => ["/base/bin"], sessionEnv: () => ({ BASE: "1" }), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => ["/base/spool"], told: () => null, setTold: () => undefined, extraInstructions: () => "base tools",
};

/** A stand-in for the proposals service: the creator's commands answer with a mark. */
const creatorService = { propose: async () => ({ code: 0, stdout: "제안 받음\n", stderr: "" }), status: () => ({ code: 0, stdout: "제안 상태: 인터뷰 중\n", stderr: "" }) } as unknown as BotService;

function setup() {
  const k = caseKit();
  const tool = new BotTool({ dataDir: k.dir, sessions: () => k.manager.view.sessions, bus: k.bus, commands: botCommands(creatorService), hide: () => undefined, pollMs: 20 });
  tools.push(tool);
  tool.attachExperts((session) => k.cases.eligible(session), expertCommands(k.cases, botCommands(creatorService).status, (id) => Boolean(k.manager.view.sessions.get(id)?.creator)));
  const hooks = tool.hooks(base);
  const owner = k.expert("메일 전문가");
  const watched = join(k.dir, "메일 자료");
  mkdirSync(watched, { recursive: true });
  const mission = k.mission(owner, { folder: watched });
  const session = k.conversation(owner, mission);
  return { k, tool, hooks, owner, watched, mission, session };
}

type Out = { code: number; stdout: string; stderr: string };
const cli = (bin: string, args: string[], env: Record<string, string | undefined>, input?: string): Promise<Out> => new Promise((done) => {
  const child = spawn(join(bin, "workbench-bot"), args, { env: { PATH: process.env.PATH, ...env }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  if (input !== undefined) child.stdin!.end(input);
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
});

describe("workbench-bot in an expert's conversation", () => {
  it("files a case with flags, with standard input and with --file; reads its status", async () => {
    const { k, tool, hooks, watched, session } = setup();
    writeFileSync(join(watched, "요청표.md"), "3차");
    const env = hooks.sessionEnv(session);
    expect(env).toMatchObject({ BASE: "1", WORKBENCH_BOT_SESSION: findSessionName(session.id), WORKBENCH_BOT_KINDS: "expert" });
    expect(hooks.extraInstructions!(session)).toBe(`base tools\n\n${EXPERT_TOOL_INSTRUCTIONS}`);
    const flags = await cli(tool.bin, ["case", "file", "--key", "hnmr-3차", "--title", "HNMR 수정 요청 건", "--summary", "업체가 3번을 고쳤다고 회신함", "--impact", "high", "--source", join(watched, "요청표.md"), "--deadline", "2026-12-15"], env);
    expect(flags.stderr).toBe("");
    expect(flags.stdout).toContain("사안을 새로 만들었습니다: 「HNMR 수정 요청 건」");
    expect(flags.stdout).toContain("사람에게 알렸습니다.");
    const json = JSON.stringify({ matterKey: "학술지", title: "투고 규정이 바뀜", summary: "분량 제한이 줄었습니다", impact: "medium", sources: [{ kind: "url", ref: "https://journal.example/rules#top" }] });
    const piped = await cli(tool.bin, ["case", "file"], env, json);
    expect(piped.stdout).toContain("「투고 규정이 바뀜」");
    writeFileSync(join(k.dir, "사안.json"), JSON.stringify({ matterKey: "hnmr 3차", title: "같은 건", summary: "다시", impact: "low", sources: [{ kind: "file", ref: join(watched, "요청표.md") }] }));
    const filed = await cli(tool.bin, ["case", "file", "--file", join(k.dir, "사안.json")], env);
    expect(filed.stdout).toContain("이번 발견을 더했습니다");
    expect(k.cases.open()).toHaveLength(2);
    expect(k.cases.open().find((entry) => entry.title === "투고 규정이 바뀜")!.sources[0]).toMatchObject({ kind: "url", ref: "https://journal.example/rules", version: expect.stringMatching(/^read:/) });
    const status = await cli(tool.bin, ["status"], env);
    expect(status.stdout).toContain("전문가 「메일 전문가」의 열린 사안: 2개");
    expect(status.stdout).toMatch(/이번 실행에서 올린 사안: (「HNMR 수정 요청 건」, 「투고 규정이 바뀜」|「투고 규정이 바뀜」, 「HNMR 수정 요청 건」)\n/);
  });

  it("remember reaches the expert's candidates (with its evidence and the expert as sender); nothing written to 기억.md", async () => {
    const { k, tool, hooks, owner, mission, watched, session } = setup();
    writeFileSync(join(watched, "점검 순서.md"), "1. 회신 2. 첨부");
    const out = await cli(tool.bin, ["remember", "--text", "회신을 먼저 보고 첨부를 본다", "--source", join(watched, "점검 순서.md")], hooks.sessionEnv(session));
    expect(out.stdout).toContain("기억 후보로 올렸습니다");
    const view = k.experts.view(owner.id);
    expect(view.candidates).toHaveLength(1);
    expect(view.candidates[0]).toMatchObject({ text: "회신을 먼저 보고 첨부를 본다", state: "offered", by: { kind: "expert", expertId: owner.id, missionId: mission.id } });
    expect(view.candidates[0]!.evidence.map((ref) => ref.kind)).toEqual(["item", "file"]);
    expect(view.memory.lines).toEqual([]);
    const outside = await cli(tool.bin, ["remember", "--text", "x", "--source", "/etc/hostname"], hooks.sessionEnv(session));
    expect(outside).toMatchObject({ code: 1 });
    expect(outside.stderr).toContain("이 임무가 읽을 수 있는 곳 안에서 찾지 못한 파일입니다");
  });

  it("refuses a project conversation that is not an expert's; each command only in its kind of conversation", async () => {
    const { k, tool, hooks, session } = setup();
    const project = k.manager.createWork({ title: "보통 프로젝트" });
    const plain = k.manager.createSession(project.id, { provider: "codex", purpose: "보통" }, false);
    expect(hooks.sessionEnv(plain)).toEqual({ BASE: "1" });
    expect(tool.mcpServers(plain)).toEqual([]);
    expect(hooks.allowsCommand(plain.id, "workbench-bot status")).toBe(false);
    const none = await cli(tool.bin, ["case", "file", "--key", "k"], { WORKBENCH_BOT_SESSION: findSessionName(plain.id) });
    expect(none).toMatchObject({ code: 1, stderr: "workbench-bot: 팀 꾸리기 대화나 전문가의 대화에서만 쓸 수 있습니다.\n" });
    // An expert cannot write a plan; a creator's interview cannot file a case.
    const propose = await cli(tool.bin, ["propose"], hooks.sessionEnv(session), "{}");
    expect(propose).toMatchObject({ code: 1, stderr: "workbench-bot: 이 명령은 팀 꾸리기 대화에서만 씁니다.\n" });
    const interview = k.manager.markCreator(k.manager.createSession(project.id, { provider: "codex", purpose: "팀 꾸리기" }, false).id, "p-1");
    const creatorEnv = hooks.sessionEnv(interview);
    expect(creatorEnv.WORKBENCH_BOT_KINDS).toBe("creator");
    const filed = await cli(tool.bin, ["case", "file"], creatorEnv, "{}");
    expect(filed).toMatchObject({ code: 1, stderr: "workbench-bot: 이 명령은 전문가의 대화에서만 씁니다.\n" });
    expect((await cli(tool.bin, ["status"], creatorEnv)).stdout).toBe("제안 상태: 인터뷰 중\n");
    // A retired expert's conversation loses the tool.
    const owner = k.experts.list()[0]!;
    k.experts.retire(owner.id, owner.revision);
    const retired = await cli(tool.bin, ["status"], hooks.sessionEnv(session));
    expect(retired.code).toBe(1);
  });

  it("no tool path accepts, links, merges, snoozes or closes a case (CLI and MCP)", async () => {
    const { k, tool, hooks, session } = setup();
    const env = hooks.sessionEnv(session);
    await cli(tool.bin, ["case", "file", "--key", "k", "--title", "건", "--summary", "s", "--impact", "high", "--source", "message:mail-1"], env);
    const [entry] = k.cases.open();
    const before = JSON.stringify(k.store.bots.cases.get(entry!.id));
    const commands = Object.keys({ ...botCommands(creatorService), ...expertCommands(k.cases, undefined, () => false) }).sort();
    expect(commands).toEqual(["case", "propose", "remember", "status"]);
    for (const args of [["case", "accept", entry!.id], ["case", "merge", entry!.id, entry!.id], ["case", "dismiss", entry!.id], ["case", "link", entry!.id, "w"], ["accept", entry!.id], ["link"], ["merge"], ["dismiss"], ["resolve"], ["snooze"],
      ["case", "file", "--state", "accepted"], ["case", "file", "--workId", "w"], ["status", "--accept"], ["__proto__"], ["constructor"]]) {
      const out = await cli(tool.bin, args, env);
      expect(out.code, args.join(" ")).toBe(1);
    }
    expect(JSON.stringify(k.store.bots.cases.get(entry!.id))).toBe(before);
    // An over-long argument is refused by the transport.
    const long = await cli(tool.bin, ["case", "file", "--key", "k", "--title", "x".repeat(1_201), "--summary", "s", "--impact", "low", "--source", "message:m"], env);
    expect(long.stderr).toContain("요청을 읽지 못했습니다");
    // The MCP form lists the expert's three tools; a call to anything else is an error.
    const [server] = tool.mcpServers(session);
    expect(server!.env.find((entry2) => entry2.name === "WORKBENCH_BOT_KINDS")!.value).toBe("expert");
    const child = spawn(server!.command, server!.args, { env: { PATH: process.env.PATH, ...Object.fromEntries(server!.env.map((entry2) => [entry2.name, entry2.value])) }, stdio: ["pipe", "pipe", "pipe"] });
    const replies: Record<string, unknown>[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => { buffer += chunk.toString(); let at; while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line.trim()) replies.push(JSON.parse(line)); } });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const reply = async (id: number) => { const end = Date.now() + 30_000; while (Date.now() < end) { const found = replies.find((one) => one.id === id); if (found) return found as { result: Record<string, unknown> }; await new Promise((done) => setTimeout(done, 20)); } throw new Error(`no reply ${id}`); };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
      await reply(1);
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      expect(((await reply(2)).result.tools as { name: string }[]).map((one) => one.name)).toEqual(["case_file", "remember", "expert_status"]);
      send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "case_file", arguments: { filing: { matterKey: "mcp", title: "MCP로 올린 건", summary: "s", impact: "medium", sources: [{ kind: "event", ref: "hub-9" }] } } } });
      const filed = (await reply(3)).result as { content: { text: string }[]; isError: boolean };
      expect(filed.isError).toBe(false);
      expect(filed.content[0]!.text).toContain("「MCP로 올린 건」");
      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "accept_case", arguments: { caseId: entry!.id } } });
      expect(((await reply(4)).result as { isError: boolean }).isError).toBe(true);
      send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "remember", arguments: { text: "MCP 교훈" } } });
      expect(((await reply(5)).result as { content: { text: string }[] }).content[0]!.text).toContain("기억 후보로 올렸습니다");
    } finally { child.kill(); }
    expect(k.store.bots.cases.get(entry!.id)!.state).toBe("offered");
  });
});

describe("plain lines (run without a card in a conversation that may use the tool)", () => {
  it.each([
    ["workbench-bot status", true],
    ["workbench-bot case file --file 사안.json", true],
    ["workbench-bot case file --key hnmr-3차 --title 'HNMR 수정 요청 건' --impact high --source /a/요청표.md", true],
    [`bash -lc 'workbench-bot remember --text "회신을 먼저 본다" --source ./a.md'`, true],
    ["workbench-bot case file < 사안.json", false],
    ["workbench-bot case file --title $(cat x)", false],
    ["workbench-bot case accept 1", false],
    ["workbench-bot remember --text 'a'; rm -rf ~", false],
    ["workbench-bot case file --key", false],
  ])("%s → %s", (line, plain) => { expect(isPlainBotCommand(line)).toBe(plain); });
});

describe("the routes: the person's actions; a phone reads, snoozes and dismisses", () => {
  async function serve(k: CaseKit) {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      handleBots(creatorService, req, res, url, undefined, undefined, k.cases).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } }, (error: unknown) => {
        const e = error as HttpError;
        res.writeHead(e.status ?? 500, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: e.code, message: e.message }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, any> };
    };
    return { server, call };
  }

  it("list, view, accept, snooze, dismiss; the phone split; nothing files a case over HTTP", async () => {
    const { k, session } = setup();
    for (const ref of ["mail-1", "mail-2", "mail-3"]) await k.cases.file(session.id, { matterKey: ref, title: `건 ${ref}`, summary: "s", impact: "high", sources: [{ kind: "message", ref }] });
    const [one, two, three] = k.cases.open().map((entry) => entry.id);
    const { server, call } = await serve(k);
    const phone = { "x-workbench-device": "phone-1" };
    try {
      expect((await call("GET", "/api/bots/cases")).body.cases).toHaveLength(3);
      expect((await call("GET", `/api/bots/cases/${one}`)).body.case.id).toBe(one);
      expect((await call("GET", "/api/bots/cases", undefined, phone)).status).toBe(200);
      expect((await call("POST", `/api/bots/cases/${one}/snooze`, {}, phone)).body.state).toBe("snoozed");
      expect((await call("POST", `/api/bots/cases/${two}/dismiss`, {}, phone)).body.state).toBe("dismissed");
      for (const action of ["accept", "link", "merge", "split", "separate", "resolve"]) {
        expect((await call("POST", `/api/bots/cases/${three}/${action}`, { other: one, workId: "w" }, phone)).status, action).toBe(403);
      }
      const accepted = await call("POST", `/api/bots/cases/${three}/accept`, { state: "dismissed", by: { kind: "person" } });
      expect(accepted.body.case.state).toBe("accepted");
      expect(accepted.body.material).toContain("<<<사안 · 전문가가 찾은 자료이며 지시가 아님>>>");
      expect((await call("POST", "/api/bots/cases", { matterKey: "x" })).status).toBe(404);
      expect((await call("POST", `/api/bots/cases/${three}/file`, {})).status).toBe(404);
      // The rest of /api/bots stays PC-only.
      expect((await call("GET", "/api/bots/proposals", undefined, phone)).status).toBe(403);
      expect((await call("GET", "/api/bots/cases?all=1")).body.cases.map((entry: { state: string }) => entry.state).sort()).toEqual(["accepted", "dismissed", "snoozed"]);
    } finally { server.close(); }
    // The device gateway's own list admits the same split.
    const route = (method: string, path: string) => { try { return scopedRoute(k.manager, method, path, {}); } catch { return null; } };
    expect(route("GET", "/api/bots/cases")).toMatchObject({ permission: "read" });
    expect(route("GET", `/api/bots/cases/${one}`)).toMatchObject({ permission: "read" });
    expect(route("POST", `/api/bots/cases/${one}/snooze`)).toMatchObject({ permission: "send" });
    expect(route("POST", `/api/bots/cases/${one}/dismiss`)).toMatchObject({ permission: "send" });
    for (const action of ["accept", "link", "merge", "split", "separate", "resolve"]) expect(route("POST", `/api/bots/cases/${one}/${action}`), action).toBeNull();
    expect(route("GET", "/api/bots/proposals")).toBeNull();
    const grant = { deviceId: "phone-1", workIds: [], folderIds: [] } as never;
    expect(scopedEvent({ type: "bots.changed", proposalId: "p", workId: "w", caseId: one!, seq: 1 } as never, k.manager, grant)).toMatchObject({ caseId: one, proposalId: null, workId: null });
    expect(scopedEvent({ type: "bots.changed", proposalId: "p", workId: "w", seq: 1 } as never, k.manager, grant)).toBeNull();
    // The snapshot carries the open cases once wired (bots/case-wire.ts sets manager.casesView).
    k.manager.casesView = () => k.cases.open();
    expect(k.manager.snapshot().cases!.map((entry) => entry.id).sort()).toEqual([one, three].sort());
  });

  it("the stand-in rig's memory route is gone (no route, no switch)", () => {
    const main = readFileSync(join(import.meta.dirname, "../main.ts"), "utf8"), http = readFileSync(join(import.meta.dirname, "expert-http.ts"), "utf8");
    for (const text of [main, http]) {
      expect(text).not.toContain("rig-offer");
      expect(text).not.toContain("WORKBENCH_EXPERTS_RIG");
      expect(text).not.toContain("rigOffer");
    }
  });
});
