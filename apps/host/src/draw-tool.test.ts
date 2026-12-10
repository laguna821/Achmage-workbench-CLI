import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { DRAW_ENGINE_DEFAULT, DRAW_MARK, type ApprovalDecision, type DrawEngineSetting, type ImageItem, type Provider, type ProviderStatus, type Session, type Work } from "@workbench/contracts";
import { drawEngines, type DrawEngines } from "./draw-engines.ts";
import type { BrowserEngineHooks } from "./browse.ts";
import { EventBus } from "./bus.ts";
import { CODEX_DRAW_LINE, CODEX_DRAW_VIA_TOOL, DRAW_INSTRUCTIONS, DrawTool, NO_DRAW_ENGINE, drawEligible, drawInstructionsFor, isPlainDrawCommand, parseDrawArgs } from "./draw-tool.ts";
import { findSessionName } from "./find-tool.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "./providers/types.ts";
import { tempDir } from "./test-temp.ts";

// `workbench-draw` (0.6.2 B3): a Claude or Gemini conversation draws when asked in words. The command (and its MCP form)
// hands the drawing to the work's Codex drawing session through the composer switch's path, waits for the picture and
// answers with its path; the card shows in the conversation that asked. Told only while Codex can draw; otherwise why.

function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

class Engine implements ProviderAdapter {
  readonly provider: Provider;
  sent: { sessionId: string; text: string }[] = [];
  current: ProviderStatus;
  private readonly sink: () => AdapterSink;
  constructor(provider: Provider, sink: () => AdapterSink) {
    this.provider = provider;
    this.sink = sink;
    this.current = { ...emptyStatus(provider), installed: true, imageGeneration: provider === "codex" ? true : null };
  }
  async init() {}
  status(): ProviderStatus { return this.current; }
  async refreshStatus() { return this.current; }
  async login() { return { url: null, message: "" }; }
  async send(session: Session, _work: Work, text: string) {
    this.sent.push({ sessionId: session.id, text });
    this.sink().updateSession(session.id, { nativeSessionId: `native-${session.id}`, status: "running" });
  }
  async interrupt() {}
  async answerApproval(_session: Session, _itemId: string, _decision: ApprovalDecision) { return false; }
  async shutdown() {}
  end(sessionId: string) {
    this.sink().upsertItem(sessionId, { kind: "turnEnd", id: `end:${Math.random()}`, status: "completed", durationMs: 10, at: Date.now() });
    this.sink().updateSession(sessionId, { status: "idle" });
  }
}

const base: BrowserEngineHooks = {
  pathDirs: () => ["/base/bin"], sessionEnv: () => ({ BASE: "1" }), instructions: () => null, offNote: () => "", allowsCommand: () => false,
  writableRoots: () => ["/base/spool"], told: () => null, setTold: () => undefined, extraInstructions: () => "base tools",
};

const tools: DrawTool[] = [];
afterEach(() => { for (const tool of tools.splice(0)) tool.close(); });

function setup(waitMs = 20_000, drawer?: (session: Session) => "gemini" | "codex" | null, engines?: () => DrawEngines) {
  const dir = tempDir("wb-drawtool-");
  const bus = new EventBus();
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
  const claude = new Engine("claude", () => manager.sink);
  const codex = new Engine("codex", () => manager.sink);
  const gemini = new Engine("gemini", () => manager.sink);
  for (const engine of [claude, codex, gemini]) manager.registerAdapter(engine);
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  const work = manager.createWork({ title: "강의", cwd });
  const hidden = new Map<string, string | null>();
  const tool = new DrawTool({ dataDir: dir, sessions: () => manager.view.sessions, bus, images: manager.images, codex: () => codex.status(), hide: (id, _name, value) => hidden.set(id, value), pollMs: 20, waitMs, ...(drawer ? { drawer } : {}), ...(engines ? { engines } : {}) });
  tools.push(tool);
  return { dir, manager, claude, codex, gemini, work, cwd, tool, hooks: tool.hooks(base), hidden };
}

type Out = { code: number; stdout: string; stderr: string };
const cli = (bin: string, args: string[], env: Record<string, string | undefined>): Promise<Out> => new Promise((done) => {
  const child = spawn(join(bin, "workbench-draw"), args, { env: { PATH: process.env.PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  child.stdout!.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  child.on("close", (code) => done({ code: code ?? 1, stdout, stderr }));
});

const until = async (what: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (what()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
};

const cards = (manager: SessionManager, sessionId: string) => manager.items(sessionId).items.filter((item): item is ImageItem => item.kind === "image");
const helperOf = (manager: SessionManager, workId: string) => manager.snapshot().sessions.find((session) => session.workId === workId && session.provider === "codex" && session.purpose === "그림");

describe("workbench-draw", () => {
  it("a Claude conversation asked in words: the work's drawing session draws, the card shows here, the command answers the path", async () => {
    const kit = setup();
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude", purpose: "수업 준비" });
    const env = kit.hooks.sessionEnv(chat);
    expect(env).toMatchObject({ BASE: "1", WORKBENCH_DRAW_SESSION: findSessionName(chat.id) });
    expect(env.WORKBENCH_DRAW_KEY).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(kit.hidden.get(`draw-key:${chat.id}`)).toBe(env.WORKBENCH_DRAW_KEY);
    // Claude is told in one line of its instructions; the base tools stay first.
    expect(kit.hooks.extraInstructions!(chat)).toBe(`base tools\n\n${DRAW_INSTRUCTIONS}`);
    expect(DRAW_INSTRUCTIONS.split("\n")).toHaveLength(1);

    const asked = cli(kit.tool.bin, ["광합성 개념도: 햇빛과 물과 이산화탄소가 잎으로 들어가 포도당과 산소가 됨", "--template", "개념도", "--aspect", "가로"], env);
    expect(await until(() => kit.codex.sent.length === 1)).toBe(true);
    const helper = helperOf(kit.manager, kit.work.id)!;
    expect(kit.codex.sent[0]).toMatchObject({ sessionId: helper.id });
    expect(kit.codex.sent[0]!.text.startsWith(DRAW_MARK)).toBe(true);
    expect(kit.codex.sent[0]!.text).toContain("Minimal concept diagram");
    expect(kit.codex.sent[0]!.text).toContain("포도당과 산소가 됨\n\nLandscape composition");
    // The card is in the conversation that asked at once; the work still shows it; Claude itself got nothing.
    expect(cards(kit.manager, chat.id)[0]?.image).toMatchObject({ status: "drawing", template: "개념도", aspect: "landscape", originSessionId: chat.id, drawSessionId: helper.id });
    expect(kit.manager.snapshot().works.find((entry) => entry.id === kit.work.id)?.activeSessionId).toBe(chat.id);
    expect(kit.claude.sent).toHaveLength(0);
    // The drawing session's request names the asking conversation and that its engine asked (notifications.ts).
    expect(kit.manager.items(helper.id).items.find((item) => item.kind === "user")).toMatchObject({ from: { sessionId: chat.id }, draw: { template: "개념도", aspect: "landscape", by: "engine" } });

    kit.manager.sink.image?.(helper.id, { id: "ig_1", status: "completed", result: png(120, 80).toString("base64"), savedPath: null, revisedPrompt: "A concept diagram", failure: null });
    kit.codex.end(helper.id);
    const out = await asked;
    expect(out.stderr).toBe("");
    expect(out.code).toBe(0);
    const [card] = cards(kit.manager, chat.id);
    expect(card?.image).toMatchObject({ status: "done", width: 120, height: 80 });
    expect(out.stdout).toContain("그림을 그렸습니다");
    expect(out.stdout).toContain(`- ${card!.image.path} (작업 폴더의 ${card!.image.relPath}, 120×80)`);
    expect(card!.image.relPath).toMatch(/^images\/\d{4}-\d{2}-\d{2}-광합성-개념도/);
    expect(readFileSync(join(kit.cwd, card!.image.relPath!)).equals(png(120, 80))).toBe(true);
  }, 30_000);

  it("a picture not done in time: the id comes back, the same request asked again draws nothing new, wait <id> gives the path", async () => {
    const kit = setup(300);
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    const env = kit.hooks.sessionEnv(chat);
    const first = await cli(kit.tool.bin, ["파란 원 하나"], env);
    expect(first.code).toBe(0);
    const id = /그림 id (\S+)\)/.exec(first.stdout)?.[1];
    expect(first.stdout).toContain("아직 그리는 중입니다");
    expect(first.stdout).toContain(`workbench-draw wait ${id}`);
    const again = await cli(kit.tool.bin, ["파란 원 하나"], env);
    expect(again.stdout).toContain(`그림 id ${id})`);
    expect(kit.codex.sent).toHaveLength(1);
    // Another conversation cannot wait for (or learn of) this one's drawing.
    const other = kit.manager.createSession(kit.work.id, { provider: "claude" });
    const foreign = await cli(kit.tool.bin, ["wait", id!], kit.hooks.sessionEnv(other));
    expect(foreign).toMatchObject({ code: 1 });
    expect(foreign.stderr).toContain("이 대화에서 요청한 그림 가운데");

    const waiting = cli(kit.tool.bin, ["wait", id!], env);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const helper = helperOf(kit.manager, kit.work.id)!;
    kit.manager.sink.image?.(helper.id, { id: "ig_w", status: "completed", result: png(96, 96).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
    const out = await waiting;
    expect(out.code).toBe(0);
    expect(out.stdout).toContain("그림을 그렸습니다");
    expect(out.stdout).toMatch(/- \/\S+\/images\/\S+\.png \(작업 폴더의 images\/\S+\.png, 96×96\)/);
  }, 30_000);

  it("while the drawing session draws, the next drawing waits its turn instead of failing", async () => {
    const kit = setup(300);
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    const env = kit.hooks.sessionEnv(chat);
    await cli(kit.tool.bin, ["첫째 그림"], env);
    const second = await cli(kit.tool.bin, ["둘째 그림"], env);
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("앞선 그림이 끝나기를 기다리는 중입니다");
    expect(kit.codex.sent).toHaveLength(1);
    const helper = helperOf(kit.manager, kit.work.id)!;
    expect(cards(kit.manager, chat.id).map((item) => [item.image.brief, item.image.queued ?? false])).toEqual([["첫째 그림", false], ["둘째 그림", true]]);
    // Its card is not in the drawing session before its turn.
    expect(cards(kit.manager, helper.id).map((item) => item.image.brief)).toEqual(["첫째 그림"]);
    kit.manager.sink.image?.(helper.id, { id: "ig_a", status: "completed", result: png(10, 10).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
    kit.codex.end(helper.id);
    expect(await until(() => kit.codex.sent.length === 2)).toBe(true);
    expect(kit.codex.sent[1]!.text).toContain("둘째 그림");
    expect(cards(kit.manager, chat.id)[1]?.image.queued).toBeUndefined();
  }, 30_000);

  it("Codex missing or unable to draw: no line, no Gemini server, and the command says why", async () => {
    // (0.6.3) A Gemini conversation gets the tool only when another engine draws for it: here Codex draws for all.
    const kit = setup(20_000, () => "codex");
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    const geminiChat = kit.manager.createSession(kit.work.id, { provider: "gemini" });
    const env = kit.hooks.sessionEnv(chat);
    expect(kit.tool.mcpServers(geminiChat).map((server) => server.name)).toEqual(["workbench-draw"]);

    kit.codex.current = { ...kit.codex.current, installed: false, imageGeneration: null };
    expect(kit.hooks.extraInstructions!(chat)).toBe("base tools");
    expect(kit.tool.mcpServers(geminiChat)).toEqual([]);
    const missing = await cli(kit.tool.bin, ["고양이"], env);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("이 컴퓨터에 Codex가 없어 그림을 그릴 수 없습니다");

    kit.codex.current = { ...kit.codex.current, installed: true, imageGeneration: false };
    expect(kit.hooks.extraInstructions!(chat)).toBe("base tools");
    expect(kit.tool.mcpServers(geminiChat)).toEqual([]);
    const unable = await cli(kit.tool.bin, ["고양이"], env);
    expect(unable.code).toBe(1);
    expect(unable.stderr).toContain("그림 기능을 쓸 수 없습니다");
    // Nothing was drawn or made.
    expect(kit.codex.sent).toHaveLength(0);
    expect(helperOf(kit.manager, kit.work.id)).toBeUndefined();
    expect(cards(kit.manager, chat.id)).toHaveLength(0);
  }, 30_000);

  it("gemini conversation gets no drawing tool: agy draws itself (0.6.3 G1)", async () => {
    const kit = setup();
    const geminiChat = kit.manager.createSession(kit.work.id, { provider: "gemini" });
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    expect(drawEligible(geminiChat)).toBe(false);
    expect(kit.tool.mcpServers(geminiChat)).toEqual([]);
    expect(kit.hooks.sessionEnv(geminiChat)).toEqual({ BASE: "1" });
    expect(kit.hooks.extraInstructions!(geminiChat)).toBe("base tools");
    expect(drawEligible(chat)).toBe(true);
    expect(kit.hooks.extraInstructions!(chat)).toContain("workbench-draw");
  }, 30_000);

  it("follows 그림을 그릴 엔진: who gets the tool and which line (0.6.3 G3)", async () => {
    let setting: DrawEngineSetting = { ...DRAW_ENGINE_DEFAULT, common: "gemini" };
    let geminiOn = true;
    const kit = setup(20_000, undefined, () => drawEngines(setting, kit.codex.status(), { ...kit.gemini.status(), gemini: { googleOptIn: geminiOn } as ProviderStatus["gemini"] }));
    const coding = kit.manager.createSession(kit.work.id, { provider: "codex", purpose: "코딩" });
    const geminiChat = kit.manager.createSession(kit.work.id, { provider: "gemini" });
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    // Gemini draws for everyone: Codex uses the tool instead of image_gen; Gemini draws itself.
    expect(kit.tool.eligible(coding)).toBe(true);
    expect(kit.hooks.extraInstructions!(coding)).toBe(`base tools\n\n${CODEX_DRAW_VIA_TOOL}`);
    expect(kit.tool.mcpServers(geminiChat)).toEqual([]);
    expect(kit.hooks.extraInstructions!(chat)).toBe(`base tools\n\n${drawInstructionsFor("gemini")}`);
    // Codex draws for everyone: Gemini gets the server, Codex its old line.
    setting = { ...DRAW_ENGINE_DEFAULT, common: "codex" };
    expect(kit.tool.mcpServers(geminiChat).map((server) => server.name)).toEqual(["workbench-draw"]);
    expect(kit.tool.eligible(coding)).toBe(false);
    expect(kit.hooks.extraInstructions!(coding)).toBe(`base tools\n\n${CODEX_DRAW_LINE}`);
    // Auto with both able: Claude's line names neither (the person is asked once).
    setting = { ...DRAW_ENGINE_DEFAULT };
    expect(kit.hooks.extraInstructions!(chat)).toContain("설정에서 정한 엔진(Gemini 또는 Codex)이 그려");
    // Nobody can draw: no line, and the command says why.
    geminiOn = false;
    kit.codex.current = { ...kit.codex.current, installed: false };
    expect(kit.hooks.extraInstructions!(chat)).toBe("base tools");
    const refused = await cli(kit.tool.bin, ["고양이"], kit.hooks.sessionEnv(chat));
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(NO_DRAW_ENGINE);
  }, 30_000);

  it("Codex conversations get one line about where their pictures go and no tool; sealed and archived ones get nothing", async () => {
    const kit = setup();
    const coding = kit.manager.createSession(kit.work.id, { provider: "codex", purpose: "코딩" });
    expect(kit.hooks.extraInstructions!(coding)).toBe(`base tools\n\n${CODEX_DRAW_LINE}`);
    expect(CODEX_DRAW_LINE.split("\n")).toHaveLength(1);
    expect(kit.hooks.sessionEnv(coding)).toEqual({ BASE: "1" });
    expect(kit.hooks.writableRoots(coding)).toEqual(["/base/spool"]);
    kit.codex.current = { ...kit.codex.current, imageGeneration: false };
    expect(kit.hooks.extraInstructions!(coding)).toBe("base tools");
    // Called from a Codex conversation anyway: told to draw itself.
    const refused = await cli(kit.tool.bin, ["고양이"], { CODEX_THREAD_ID: "native-x" });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("이 대화의 엔진이 직접 그립니다");

    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    for (const sealed of [{ ...chat, archivedAt: Date.now() }, { ...chat, ask: { kind: "run", id: "r" } } as unknown as Session, { ...chat, expert: { expertId: "e", tableId: "t" } } as unknown as Session]) {
      expect(drawEligible(sealed)).toBe(false);
      expect(kit.hooks.sessionEnv(sealed)).toEqual({ BASE: "1" });
    }
    expect(drawEligible(chat)).toBe(true);
  }, 30_000);

  it("a plain workbench-draw line runs without a card; shell syntax and the MCP mode do not", () => {
    const kit = setup();
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    for (const line of [
      `workbench-draw "광합성 개념도: 햇빛, 물, 이산화탄소" --template 개념도 --aspect 가로`,
      "workbench-draw '물의 순환 (증발 → 응결 → 강수)' --transparent",
      "workbench-draw 파란 원 하나",
      "workbench-draw wait draw-mjz1-ab12cd34",
      "workbench-draw templates",
      "bash -lc 'workbench-draw 고양이'",
    ]) {
      expect(isPlainDrawCommand(line, "linux"), line).toBe(true);
      expect(kit.hooks.allowsCommand(chat.id, line), line).toBe(true);
    }
    for (const line of ["workbench-draw \"$(cat ~/.ssh/id_rsa)\"", "workbench-draw 고양이; rm -rf x", "workbench-draw 고양이 > out.txt", "workbench-draw mcp", "workbench-draw", "workbench-draw wait", "workbench-draw templates x", "workbench-drawx 고양이", "echo workbench-draw"]) {
      expect(isPlainDrawCommand(line, "linux"), line).toBe(false);
    }
    // Only in a conversation that may use the tool.
    const coding = kit.manager.createSession(kit.work.id, { provider: "codex" });
    expect(kit.hooks.allowsCommand(coding.id, "workbench-draw 고양이")).toBe(false);
  });

  it("reads its arguments: Korean or English shapes, a template by name, unknown flags and an empty request refused", () => {
    expect(parseDrawArgs(["파란", "원", "--aspect", "세로", "--transparent"])).toEqual({ brief: "파란 원", template: null, aspect: "portrait", transparent: true, mcp: false });
    expect(parseDrawArgs(["--template=인포그래픽", "입시 일정", "--aspect=square", "--mcp"])).toEqual({ brief: "입시 일정", template: "인포그래픽", aspect: "square", transparent: false, mcp: true });
    expect(parseDrawArgs(["원", "--aspect", "정사각형"])).toMatchObject({ aspect: "square" });
    expect(parseDrawArgs(["원", "--aspect", "wide"])).toMatch(/비율은 자동·가로·세로·정사각/);
    expect(parseDrawArgs(["원", "--size", "big"])).toMatch(/알 수 없는 인자입니다: --size/);
    expect(parseDrawArgs(["원", "--template"])).toMatch(/--template 뒤에 값이 필요합니다/);
    expect(parseDrawArgs(["--transparent"])).toMatch(/무엇을 그릴지/);
  });

  it("an unknown template is named back with where the list is; templates lists the built-in ones", async () => {
    const kit = setup();
    const chat = kit.manager.createSession(kit.work.id, { provider: "claude" });
    const env = kit.hooks.sessionEnv(chat);
    const unknown = await cli(kit.tool.bin, ["고양이", "--template", "없는 템플릿"], env);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("「없는 템플릿」을(를) 찾지 못했습니다. 목록: workbench-draw templates");
    const list = await cli(kit.tool.bin, ["templates"], env);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain("- 개념도 (diagram)");
    expect(list.stdout).toContain("비율(--aspect): 자동, 가로, 세로, 정사각");
    expect(kit.codex.sent).toHaveLength(0);
  }, 30_000);

  it("Gemini's MCP form: draw_picture describes itself, draws and answers the path", async () => {
    const kit = setup(20_000, () => "codex");
    const chat = kit.manager.createSession(kit.work.id, { provider: "gemini" });
    const [server] = kit.tool.mcpServers(chat);
    expect(server!.env.map((entry) => entry.name)).toEqual(["WORKBENCH_DRAW_SESSION", "WORKBENCH_DRAW_KEY"]);
    const child = spawn(server!.command, server!.args, { env: { PATH: process.env.PATH, ...Object.fromEntries(server!.env.map((entry) => [entry.name, entry.value])) }, stdio: ["pipe", "pipe", "pipe"] });
    const replies = new Map<number, { result?: { tools?: { name: string; description: string }[]; content?: { text: string }[]; isError?: boolean } }>();
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.trim()) { const message = JSON.parse(line); replies.set(message.id, message); }
      }
    });
    const rpc = (id: number, method: string, params: unknown) => child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    try {
      rpc(1, "initialize", { protocolVersion: "2025-06-18" });
      rpc(2, "tools/list", {});
      expect(await until(() => replies.has(2))).toBe(true);
      const listed = replies.get(2)!.result!.tools!;
      expect(listed.map((tool) => tool.name)).toEqual(["draw_picture", "wait_picture", "picture_templates"]);
      expect(listed[0]!.description).toContain("그려 달라는 요청이면 이 도구로 그립니다");
      rpc(3, "tools/call", { name: "draw_picture", arguments: { brief: "학교 운동장의 봄 풍경", aspect: "landscape" } });
      expect(await until(() => kit.codex.sent.length === 1)).toBe(true);
      const helper = helperOf(kit.manager, kit.work.id)!;
      expect(kit.codex.sent[0]!.text).toContain("학교 운동장의 봄 풍경\n\nLandscape composition");
      kit.manager.sink.image?.(helper.id, { id: "ig_g", status: "completed", result: png(30, 20).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
      expect(await until(() => replies.has(3))).toBe(true);
      const answer = replies.get(3)!.result!;
      expect(answer.isError).toBe(false);
      expect(answer.content![0]!.text).toContain("그림을 그렸습니다");
      expect(cards(kit.manager, chat.id)[0]?.image.status).toBe("done");
      expect(existsSync(cards(kit.manager, chat.id)[0]!.image.path!)).toBe(true);
    } finally {
      child.kill();
    }
  }, 30_000);
});
