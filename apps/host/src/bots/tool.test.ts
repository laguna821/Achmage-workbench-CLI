import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Session } from "@workbench/contracts";
import type { BrowserEngineHooks } from "../browse.ts";
import { EventBus } from "../bus.ts";
import { scopedRoute } from "../devices/scope.ts";
import { HttpError } from "../errors.ts";
import { findSessionName } from "../find-tool.ts";
import { CREATOR_INSTRUCTIONS } from "./creator.ts";
import { handleBots } from "./http.ts";
import { PROPOSAL_CHANGED } from "./service.ts";
import { BotTool, botCommands, isPlainBotCommand } from "./tool.ts";
import { botKit, cleanBotKits, draftJson } from "./test-kit.ts";

// `workbench-bot` (0.5.7 B1): the transport of the spool tools with a key of the conversation's own; only a creator
// conversation may use it; no tool path approves or creates (AC-17); the HTTP routes are the PC screen's.

const dirs: string[] = [];
const tools: BotTool[] = [];
afterEach(() => {
  for (const tool of tools.splice(0)) tool.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  cleanBotKits();
});

const base: BrowserEngineHooks = {
  pathDirs: () => ["/base/bin"], sessionEnv: () => ({ BASE: "1" }), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => ["/base/spool"], told: () => null, setTold: () => undefined, extraInstructions: () => "base tools",
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "wb-bottool-"));
  dirs.push(dir);
  const kit = botKit();
  const { proposal, session } = await kit.service.startCreator({ entrance: "team", workId: "w-hnmr" });
  const bus = new EventBus();
  const hidden = new Map<string, string | null>();
  const tool = new BotTool({ dataDir: dir, sessions: () => kit.sessions, bus, commands: botCommands(kit.service), hide: (id, _name, value) => hidden.set(id, value), pollMs: 20 });
  tools.push(tool);
  const draft = join(dir, "draft.json");
  writeFileSync(draft, JSON.stringify(draftJson({ openQuestions: [] })));
  return { ...kit, dir, proposal, creator: session, bus, tool, hooks: tool.hooks(base), hidden, draft };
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

describe("workbench-bot transport", () => {
  it("a creator conversation proposes through --file and standard input, and reads its status", async () => {
    const kit = await setup();
    const env = kit.hooks.sessionEnv(kit.creator);
    expect(env).toMatchObject({ BASE: "1", WORKBENCH_BOT_SESSION: findSessionName(kit.creator.id) });
    expect(env.WORKBENCH_BOT_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(kit.hidden.get(`bot-key:${kit.creator.id}`)).toBe(env.WORKBENCH_BOT_KEY);
    const first = await cli(kit.tool.bin, ["propose", "--file", kit.draft], env);
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("제안을 받았습니다 · 판 1");
    expect(first.stdout).toMatch(/해시: [a-f0-9]{64}/);
    expect(first.stdout).toContain("- 됨: Claude 설치·로그인");
    const piped = await cli(kit.tool.bin, ["propose"], env, JSON.stringify(draftJson({ openQuestions: [], why: "다시 씁니다." })));
    expect(piped.stdout).toContain("판 2");
    const status = await cli(kit.tool.bin, ["status"], env);
    expect(status.stdout).toContain("지금 판: 2");
    // The spool folder and the key file are this user's alone.
    expect(statSync(kit.tool.root).mode & 0o777).toBe(0o700);
  });

  it("a wrong field comes back with the field named, and nothing is kept", async () => {
    const kit = await setup();
    writeFileSync(kit.draft, JSON.stringify(draftJson({ steps: [{ seq: 1, role: "없는 역할", kind: "work", instruction: "x" }] })));
    const out = await cli(kit.tool.bin, ["propose", "--file", kit.draft], kit.hooks.sessionEnv(kit.creator));
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("- steps[0].role: roles에 없는 역할입니다: 「없는 역할」.");
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
  });

  it("refuses a conversation that is not a creator, a wrong key, and another conversation's folder", async () => {
    const kit = await setup();
    const other = kit.sessions.get("s-done")!;
    expect(kit.hooks.sessionEnv(other)).toEqual({ BASE: "1" });
    expect(kit.hooks.writableRoots(other)).toEqual(["/base/spool"]);
    expect(kit.hooks.extraInstructions!(other)).toBe("base tools");
    expect(kit.tool.mcpServers(other)).toEqual([]);
    const none = await cli(kit.tool.bin, ["status"], { WORKBENCH_BOT_SESSION: findSessionName(other.id) });
    expect(none).toMatchObject({ code: 1, stderr: "workbench-bot: 팀 꾸리기 대화나 전문가의 대화에서만 쓸 수 있습니다.\n" });
    const env = kit.hooks.sessionEnv(kit.creator);
    const wrong = await cli(kit.tool.bin, ["propose", "--file", kit.draft], { ...env, WORKBENCH_BOT_KEY: "x".repeat(43) });
    expect(wrong).toMatchObject({ code: 1, stderr: "workbench-bot: 팀 꾸리기 대화나 전문가의 대화에서만 쓸 수 있습니다.\n" });
    const keyless = await cli(kit.tool.bin, ["status"], { WORKBENCH_BOT_SESSION: env.WORKBENCH_BOT_SESSION });
    expect(keyless.code).toBe(1);
    expect(kit.store.bots.revisions(kit.proposal.id)).toHaveLength(0);
  });

  it("has no command that approves or creates, in the CLI or the MCP form (AC-17)", async () => {
    const kit = await setup();
    const env = kit.hooks.sessionEnv(kit.creator);
    await cli(kit.tool.bin, ["propose", "--file", kit.draft], env);
    const hash = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    expect(Object.keys(botCommands(kit.service)).sort()).toEqual(["propose", "status"]);
    for (const args of [["approve", kit.proposal.id, hash], ["approve"], ["create"], ["provision"], ["decline"], ["status", "--approve"], ["propose", "--approve"], ["__proto__"], ["constructor"]]) {
      const out = await cli(kit.tool.bin, args, env);
      expect(out.code, args.join(" ")).toBe(1);
    }
    expect(kit.store.bots.record(kit.proposal.id)).toMatchObject({ state: "interviewing", approvedHash: null });
    // The MCP form lists two tools, neither of them an approval.
    const [server] = kit.tool.mcpServers(kit.creator);
    expect(server!.env.map((entry) => [entry.name, entry.name === "WORKBENCH_BOT_KINDS" ? entry.value : "…"])).toEqual([["WORKBENCH_BOT_SESSION", "…"], ["WORKBENCH_BOT_KEY", "…"], ["WORKBENCH_BOT_KINDS", "creator"]]);
    const child = spawn(server!.command, server!.args, { env: { PATH: process.env.PATH, ...Object.fromEntries(server!.env.map((entry) => [entry.name, entry.value])) }, stdio: ["pipe", "pipe", "pipe"] });
    const replies: Record<string, unknown>[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => { buffer += chunk.toString(); let at; while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line.trim()) replies.push(JSON.parse(line)); } });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const reply = async (id: number) => { const end = Date.now() + 30_000; while (Date.now() < end) { const found = replies.find((entry) => entry.id === id); if (found) return found as { result: Record<string, unknown> }; await new Promise((done) => setTimeout(done, 20)); } throw new Error(`no reply ${id}`); };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
      await reply(1);
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const listed = (await reply(2)).result.tools as { name: string }[];
      expect(listed.map((entry) => entry.name)).toEqual(["propose_plan", "plan_status"]);
      send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "propose_plan", arguments: { draft: draftJson({ openQuestions: [], why: "MCP로 씁니다." }) } } });
      const proposed = (await reply(3)).result as { content: { text: string }[]; isError: boolean };
      expect(proposed.isError).toBe(false);
      expect(proposed.content[0]!.text).toContain("판 2");
      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "approve_plan", arguments: { hash } } });
      expect(((await reply(4)).result as { isError: boolean }).isError).toBe(true);
    } finally { child.kill(); }
    expect(kit.store.bots.record(kit.proposal.id)!.approvedHash).toBeNull();
  });

  it("an archived creator conversation loses its folder and key", async () => {
    const kit = await setup();
    const env = kit.hooks.sessionEnv(kit.creator);
    const folder = join(kit.tool.root, "spool", env.WORKBENCH_BOT_SESSION!);
    expect(existsSync(folder)).toBe(true);
    const archived: Session = { ...kit.creator, archivedAt: 5 };
    kit.sessions.set(archived.id, archived);
    kit.bus.publish({ type: "session.upserted", session: archived });
    expect(existsSync(folder)).toBe(false);
    expect(kit.hidden.get(`bot-key:${kit.creator.id}`)).toBeNull();
    expect((await cli(kit.tool.bin, ["status"], env)).code).toBe(1);
  });

  it("Codex finds its conversation by its thread and its key in a 0600 file", async () => {
    const kit = await setup();
    const codex: Session = { ...kit.creator, provider: "codex", nativeSessionId: "thread-42" };
    kit.sessions.set(codex.id, codex);
    kit.hooks.writableRoots(codex);
    const name = findSessionName(codex.id);
    expect(JSON.parse(readFileSync(join(kit.tool.root, "threads.json"), "utf8"))).toEqual({ "thread-42": name });
    expect(statSync(join(kit.tool.root, "keys", name)).mode & 0o777).toBe(0o600);
    const out = await cli(kit.tool.bin, ["propose", "--file", kit.draft], { CODEX_THREAD_ID: "thread-42" });
    expect(out.stdout).toContain("판 1");
  });

  it("gives a creator conversation the creator's instructions and lets its plain tool lines run without a card", async () => {
    const kit = await setup();
    expect(kit.hooks.extraInstructions!(kit.creator)).toBe(`base tools\n\n${CREATOR_INSTRUCTIONS}`);
    expect(kit.hooks.pathDirs()).toContain(kit.tool.bin);
    expect(kit.hooks.allowsCommand(kit.creator.id, "workbench-bot status")).toBe(true);
    expect(kit.hooks.allowsCommand(kit.creator.id, "workbench-bot propose --file plan.json")).toBe(true);
    expect(kit.hooks.allowsCommand("s-done", "workbench-bot status")).toBe(false);
  });
});

describe("isPlainBotCommand", () => {
  it.each([
    ["workbench-bot status", true],
    ["workbench-bot propose --file plan.json", true],
    ["workbench-bot propose --file '제안 1.json'", true],
    [`bash -lc 'workbench-bot propose --file "/tmp/p.json"'`, true],
    ["workbench-bot propose < plan.json", false],
    ["workbench-bot propose --file plan.json; rm -rf ~", false],
    ["workbench-bot propose --file $(cat x)", false],
    ["workbench-bot status && curl example.org", false],
    ["workbench-bot approve", false],
    ["workbench-bot propose --file \"a$(id)\"", false],
  ])("%s → %s", (line, plain) => { expect(isPlainBotCommand(line)).toBe(plain); });
});

describe("the approval routes", () => {
  async function serve(kit: Awaited<ReturnType<typeof setup>>) {
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      handleBots(kit.service, req, res, url).then((handled) => { if (!handled) { res.writeHead(404); res.end(); } }, (error: unknown) => {
        const e = error as HttpError;
        res.writeHead(e.status ?? 500, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: e.code, message: e.message }));
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as Record<string, unknown> };
    };
    return { server, call };
  }

  it("list, view, answer, approve with the old hash (409 and the line) and the new one, twice", async () => {
    const kit = await setup();
    await cli(kit.tool.bin, ["propose", "--file", kit.draft], kit.hooks.sessionEnv(kit.creator));
    const { server, call } = await serve(kit);
    try {
      const list = await call("GET", "/api/bots/proposals?workId=w-hnmr");
      expect(list.status).toBe(200);
      expect((list.body as unknown as { id: string }[])[0]!.id).toBe(kit.proposal.id);
      const view = await call("GET", `/api/bots/proposals/${kit.proposal.id}`);
      expect(String(view.body.plan)).toContain("## 작전지도");
      const old = kit.store.bots.current(kit.proposal.id)!.revision.hash;
      writeFileSync(kit.draft, JSON.stringify(draftJson({ openQuestions: [], why: "바뀐 계획" })));
      await cli(kit.tool.bin, ["propose", "--file", kit.draft], kit.hooks.sessionEnv(kit.creator));
      const refused = await call("POST", `/api/bots/proposals/${kit.proposal.id}/approve`, { hash: old });
      expect(refused).toEqual({ status: 409, body: { code: "proposal_changed", message: PROPOSAL_CHANGED } });
      const hash = kit.store.bots.current(kit.proposal.id)!.revision.hash;
      const approved = await call("POST", `/api/bots/proposals/${kit.proposal.id}/approve`, { hash });
      expect(approved.status).toBe(200);
      const again = await call("POST", `/api/bots/proposals/${kit.proposal.id}/approve`, { hash });
      expect(again.body).toEqual(approved.body);
    } finally { server.close(); }
  });

  it("refuses a paired device's request; the device gateway has no route to /api/bots; neither has the MCP server", async () => {
    const kit = await setup();
    await cli(kit.tool.bin, ["propose", "--file", kit.draft], kit.hooks.sessionEnv(kit.creator));
    const hash = kit.store.bots.current(kit.proposal.id)!.revision.hash;
    const { server, call } = await serve(kit);
    try {
      const device = await call("POST", `/api/bots/proposals/${kit.proposal.id}/approve`, { hash }, { "x-workbench-device": "phone-1" });
      expect(device).toEqual({ status: 403, body: { code: "pc_only", message: "제안의 승인과 팀 꾸리기는 이 PC의 화면에서만 합니다." } });
      // The body cannot say who approved (there is no such field to read).
      const spoof = await call("POST", `/api/bots/proposals/${kit.proposal.id}/approve`, { hash: "0".repeat(64), by: { kind: "person" }, approvedBy: "person" });
      expect(spoof.status).toBe(409);
    } finally { server.close(); }
    expect(kit.store.bots.record(kit.proposal.id)!.approvedHash).toBeNull();
    const manager = { view: { sessions: new Map(), works: new Map() } } as never;
    for (const [method, path] of [["POST", `/api/bots/proposals/${kit.proposal.id}/approve`], ["GET", "/api/bots/proposals"], ["POST", "/api/bots/creators"]] as const) {
      expect(() => scopedRoute(manager, method, path, {}), path).toThrow();
    }
    const mcp = readFileSync(join(import.meta.dirname, "../../../../packages/client/src/mcp-server.ts"), "utf8") + readFileSync(join(import.meta.dirname, "../../../../packages/client/src/index.ts"), "utf8");
    expect(mcp).not.toContain("/api/bots");
    expect(mcp).not.toMatch(/proposal/i);
  });
});
