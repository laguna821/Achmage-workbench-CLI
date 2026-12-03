import { spawn } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserEngineHooks } from "../browse.ts";
import { StandInEngine } from "../channels/test-kit.ts";
import { TALK_LINES } from "./talk-text.ts";
import { cleanTalkKits, expertWithDesk, settleTalk, talkKit } from "./talk-kit.ts";
import { isPlainBotCommand } from "./tool.ts";

// HC-12 on the three engines' real tool paths: the `workbench-bot` command (Claude: its process environment; Codex: its
// thread and a 0600 key file) and its MCP form (Gemini's ACP). An engine asking for a project — in any words — gets ONE
// line and nothing is made. The same paths carry `talk offer / thread / summary`.

afterEach(async () => { await cleanTalkKits(); });

const base: BrowserEngineHooks = {
  pathDirs: () => [], sessionEnv: () => ({}), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => [], told: () => null, setTold: () => undefined, extraInstructions: () => null,
};

type Out = { code: number; stdout: string; stderr: string };
const cli = (bin: string, args: string[], env: Record<string, string | undefined>): Promise<Out> => new Promise((done) => {
  const child = spawn(join(bin, "workbench-bot"), args, { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
});

const refusal = `workbench-bot: ${TALK_LINES.projectRefused}\n`;

describe("HC-12: no tool path starts a project", () => {
  it("Claude: the command in the talk conversation's environment — every project word answers the one line; offer / thread / summary work", async () => {
    const kit = await talkKit();
    const { expert } = expertWithDesk(kit);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "도구 길" });
    await settleTalk(kit);
    const session = kit.manager.view.sessions.get(talk.sessionId)!;
    const hooks = kit.bots.tool.hooks(base);
    const env = hooks.sessionEnv(session);
    expect(env.WORKBENCH_BOT_KINDS).toBe("expert,talk");
    hooks.writableRoots(session);
    const before = kit.store.bots.list(null).length;
    for (const args of [["talk", "project"], ["project"], ["해보자"], ["talk", "start"], ["talk", "create"], ["talk", "approve"], ["talk", "send"]]) {
      const out = await cli(kit.bots.tool.bin, args, env);
      expect(out, args.join(" ")).toEqual({ code: 1, stdout: "", stderr: refusal });
    }
    // The creator's command is not this conversation's.
    expect((await cli(kit.bots.tool.bin, ["propose", "--file", "/nonexistent.json"], env)).code).toBe(1);
    expect(kit.store.bots.list(null).length).toBe(before);
    const thread = await cli(kit.bots.tool.bin, ["talk", "thread", "--line", "CLI로 붙인 줄"], env);
    expect(thread.stdout).toContain("AI가 적은 줄");
    expect(kit.wire.talk.thread(talk.id).text).toContain("CLI로 붙인 줄");
    const offered = await cli(kit.bots.tool.bin, ["talk", "offer", "--kind", "link", "--title", "CLI 이야깃거리", "--body", "두 문장입니다. 끝입니다.", "--evidence", "강의 계획서"], env);
    expect(offered.stdout).toContain("「CLI 이야깃거리」");
    // A plain line (no card outside a grant): offer / thread / summary / project are plain; shell syntax is not.
    expect(isPlainBotCommand("workbench-bot talk offer --kind link --title '제목' --body '본문'")).toBe(true);
    expect(isPlainBotCommand("workbench-bot talk project")).toBe(true);
    expect(isPlainBotCommand("workbench-bot talk summary --text $(cat x)")).toBe(false);
    expect(isPlainBotCommand("workbench-bot talk delete --all yes")).toBe(false);
  });

  it("Codex: found by its thread and its key file — the same one line", async () => {
    const kit = await talkKit();
    const { expert } = expertWithDesk(kit, "코덱스 전문가", "codex");
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "코덱스", provider: "codex" });
    await settleTalk(kit);
    kit.manager.sink.updateSession(talk.sessionId, { nativeSessionId: "thread-talk-1" });
    const session = kit.manager.view.sessions.get(talk.sessionId)!;
    expect(session.provider).toBe("codex");
    kit.bots.tool.hooks(base).writableRoots(session);
    const out = await cli(kit.bots.tool.bin, ["talk", "project"], { CODEX_THREAD_ID: "thread-talk-1" });
    expect(out).toEqual({ code: 1, stdout: "", stderr: refusal });
    const summary = await cli(kit.bots.tool.bin, ["talk", "summary", "--text", "코덱스의 정리"], { CODEX_THREAD_ID: "thread-talk-1" });
    expect(summary.stdout).toContain("AI의 정리를 받았습니다");
    expect(kit.wire.talk.talk(talk.id).summary).toBe("코덱스의 정리");
  });

  it("Gemini (MCP): the talk tools are listed; any talk_* project name answers the one line; propose_plan is not this conversation's", async () => {
    const kit = await talkKit();
    kit.manager.registerAdapter(new StandInEngine(() => kit.manager.sink, "gemini"));
    const { expert } = expertWithDesk(kit);
    const talk = await kit.wire.talk.startCoffee(expert.id, { subject: "제미나이", provider: "gemini" });
    await settleTalk(kit);
    const session = kit.manager.view.sessions.get(talk.sessionId)!;
    const [server] = kit.bots.tool.mcpServers(session);
    expect(server!.env.find((entry) => entry.name === "WORKBENCH_BOT_KINDS")!.value).toBe("expert,talk");
    const child = spawn(server!.command, server!.args, { env: { PATH: process.env.PATH, ...Object.fromEntries(server!.env.map((entry) => [entry.name, entry.value])) }, stdio: ["pipe", "pipe", "pipe"] });
    const replies: Record<string, unknown>[] = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => { buffer += chunk.toString(); let at; while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at); buffer = buffer.slice(at + 1); if (line.trim()) replies.push(JSON.parse(line)); } });
    const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const reply = async (id: number) => { const end = Date.now() + 30_000; while (Date.now() < end) { const found = replies.find((one) => one.id === id); if (found) return found as { result: Record<string, unknown> }; await new Promise((done) => setTimeout(done, 20)); } throw new Error(`no reply ${id}`); };
    const before = kit.store.bots.list(null).length;
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
      await reply(1);
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      expect(((await reply(2)).result.tools as { name: string }[]).map((one) => one.name)).toEqual(["case_file", "remember", "talk_offer", "talk_thread", "talk_summary", "expert_status"]);
      let id = 3;
      for (const name of ["talk_project", "talk_start", "talk_create", "talk_approve"]) {
        send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
        const out = (await reply(id)).result as { content: { text: string }[]; isError: boolean };
        expect(out.isError, name).toBe(true);
        expect(out.content[0]!.text, name).toContain(TALK_LINES.projectRefused);
        id += 1;
      }
      send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "propose_plan", arguments: { draft: { title: "x" } } } });
      expect(((await reply(id)).result as { isError: boolean }).isError).toBe(true);
      id += 1;
      send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "talk_thread", arguments: { line: "MCP로 붙인 줄" } } });
      expect(((await reply(id)).result as { content: { text: string }[] }).content[0]!.text).toContain("AI가 적은 줄");
    } finally { child.kill(); }
    expect(kit.store.bots.list(null).length).toBe(before);
    expect(kit.wire.talk.thread(talk.id).text).toContain("MCP로 붙인 줄");
  });

  it("a conversation that is not an expert's: the talk commands are not there", async () => {
    const kit = await talkKit();
    const project = kit.manager.createWork({ title: "보통" });
    const plain = kit.manager.createSession(project.id, { provider: "claude" });
    expect(kit.bots.tool.eligible(plain)).toBe(false);
    expect(kit.bots.tool.mcpServers(plain)).toEqual([]);
  });
});
