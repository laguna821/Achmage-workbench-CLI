import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";

import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { DRAW_MARK, type ApprovalDecision, type ImageItem, type Provider, type ProviderStatus, type Session, type Work } from "@workbench/contracts";
import { EventBus } from "./bus.ts";
import { cleanTemplates, engineImageBytes, imageSize, parseDrawRequest, reserveImagePath, sniffImage } from "./imagegen.ts";
import { SessionManager } from "./sessions.ts";
import { Store } from "./store.ts";
import { emptyStatus, type AdapterSink, type ProviderAdapter } from "./providers/types.ts";
import { tempDir } from "./test-temp.ts";

/** A real PNG of the given size (one gray pixel row repeated). */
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
  header[9] = 0;
  const rows = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y += 1) rows[y * (width + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

class Engine implements ProviderAdapter {
  readonly provider: Provider;
  sent: { sessionId: string; text: string; turnKey: string }[] = [];
  /** Installed and able to draw (Codex says it can; agy says nothing) unless a test says otherwise. */
  current: ProviderStatus;
  private readonly sink: () => AdapterSink;
  constructor(provider: Provider, sink: () => AdapterSink) {
    this.provider = provider;
    this.sink = sink;
    this.current = { ...emptyStatus(provider), installed: true, imageGeneration: provider === "codex" ? true : null };
  }
  async init() {}
  status(): ProviderStatus {
    return this.current;
  }
  async refreshStatus() {
    return this.status();
  }
  async login() {
    return { url: null, message: "" };
  }
  async send(session: Session, _work: Work, text: string, turnKey: string) {
    this.sent.push({ sessionId: session.id, text, turnKey });
    this.sink().updateSession(session.id, { nativeSessionId: `native-${session.id}`, status: "running" });
  }
  async interrupt() {}
  async answerApproval(_session: Session, _itemId: string, _decision: ApprovalDecision) {
    return false;
  }
  async shutdown() {}
  /** The turn ends (as the engine reports it). */
  end(sessionId: string, status: "completed" | "interrupted" | "failed" = "completed") {
    this.sink().upsertItem(sessionId, { kind: "turnEnd", id: `end:${Math.random()}`, status, durationMs: 10, at: Date.now() });
    this.sink().updateSession(sessionId, { status: "idle" });
  }
}

function setup(dir = tempDir("wb-imagegen-")) {
  const store = new Store(join(dir, "state.sqlite"));
  const manager = new SessionManager(store, new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
  const claude = new Engine("claude", () => manager.sink);
  const codex = new Engine("codex", () => manager.sink);
  manager.registerAdapter(claude);
  manager.registerAdapter(codex);
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  const work = manager.createWork({ title: "강의", cwd });
  return { dir, store, manager, claude, codex, work, cwd };
}

const images = (manager: SessionManager, sessionId: string) =>
  manager.items(sessionId).items.filter((item): item is ImageItem => item.kind === "image");

const until = async (what: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (what()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
};

describe("picture bytes", () => {
  it("takes the file Codex saved, else the base64 data, and only real images", () => {
    const dir = tempDir("wb-imagegen-bytes-");
    const data = png(30, 20);
    const saved = join(dir, "ig_1.png");
    writeFileSync(saved, data);
    expect(engineImageBytes({ savedPath: saved, result: null })).toMatchObject({ kind: "png", source: "savedPath" });
    expect(engineImageBytes({ savedPath: join(dir, "gone.png"), result: data.toString("base64") })).toMatchObject({ kind: "png", source: "result" });
    expect(engineImageBytes({ savedPath: null, result: `data:image/png;base64,${data.toString("base64")}` })?.data.equals(data)).toBe(true);
    writeFileSync(join(dir, "fake.png"), "not an image");
    expect(engineImageBytes({ savedPath: join(dir, "fake.png"), result: Buffer.from("hello").toString("base64") })).toBeNull();
    expect(engineImageBytes({ savedPath: "relative.png", result: "" })).toBeNull();
  });

  it("reads the size from the header", () => {
    const data = png(30, 20);
    expect(sniffImage(data)).toBe("png");
    expect(imageSize(data, "png")).toEqual({ width: 30, height: 20 });
    // A JPEG with a start-of-frame segment after an APP0 segment.
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x00, 0x03, 0x20, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(sniffImage(jpeg)).toBe("jpg");
    expect(imageSize(jpeg, "jpg")).toEqual({ width: 800, height: 512 });
  });

  it("never overwrites a picture: the next free name gets a number", () => {
    const cwd = tempDir("wb-imagegen-names-");
    const at = new Date(2026, 9, 28).getTime();
    const first = reserveImagePath(cwd, "파란 원", at, "png");
    expect(first).toBe(join(cwd, "images", "2026-10-28-파란-원.png"));
    mkdirSync(join(cwd, "images"));
    writeFileSync(first, "x");
    expect(reserveImagePath(cwd, "파란 원", at, "png")).toBe(join(cwd, "images", "2026-10-28-파란-원-2.png"));
  });

  it("reads a drawing request field by field", () => {
    expect(parseDrawRequest({ requestId: " r1 ", brief: "원", templateId: "", aspect: "wide", transparent: "yes", via: "new", insertInto: 3 })).toEqual({
      requestId: "r1",
      brief: "원",
      templateId: null,
      aspect: "auto",
      transparent: false,
      via: "new",
      insertInto: null,
      engine: null,
    });
  });
});

describe("templates", () => {
  it("keeps the user's templates apart from the built-in ones, which cannot be overwritten", () => {
    const { manager, dir } = setup();
    expect(manager.images.templates().templates.map((template) => template.id).slice(0, 2)).toEqual(["cmds-illustration", "infographic"]);
    const saved = manager.images.saveTemplates({
      templates: [
        { name: "  수업 슬라이드  ", prompt: "16:9 slide illustration, calm colors" },
        { id: "infographic", name: "가짜", prompt: "x" },
        { id: "mine", name: "내 것", prompt: "y", builtIn: false },
      ],
      rules: "No text inside the image.",
    });
    const mine = saved.templates.filter((template) => !template.builtIn);
    expect(mine.map((template) => template.name)).toEqual(["수업 슬라이드", "내 것"]);
    expect(mine[0]!.id).toMatch(/^tpl-/);
    expect(saved.templates.find((template) => template.id === "infographic")?.name).toBe("인포그래픽");
    expect(saved.rules).toBe("No text inside the image.");
    expect(JSON.parse(readFileSync(join(dir, "image-templates.json"), "utf8")).templates).toHaveLength(2);
    expect(() => manager.images.saveTemplates({ templates: [{ name: "", prompt: "x" }] })).toThrow(/이름과 내용/);
    expect(cleanTemplates({ templates: [{ name: "", prompt: "x" }, { name: "a", prompt: "b" }] }, false).templates).toHaveLength(1);
  });
});

describe("drawing", () => {
  it("keeps the drawing helper and image files inside the originating workspace", async () => {
    const { manager, work, cwd, codex } = setup();
    const other = join(cwd, "second"); mkdirSync(other);
    const workspace = manager.createWorkspace(work.id, { cwd: other });
    const first = manager.createSession(work.id, { provider: "claude" });
    const second = manager.createSession(work.id, { provider: "claude", workspaceId: workspace.id });
    const base = await manager.images.draw(first.id, { requestId: "base-draw", brief: "기본 그림" });
    codex.end(base.image.drawSessionId);
    const result = await manager.images.draw(second.id, { requestId: "other-draw", brief: "다른 그림" });
    const helper = manager.snapshot().sessions.find((entry) => entry.id === result.image.drawSessionId)!;
    expect(helper.workspaceId).toBe(workspace.id);
    expect(helper.id).not.toBe(base.image.drawSessionId);
    const path = join(cwd, "native.png"); writeFileSync(path, png(20, 20));
    manager.sink.image?.(helper.id, { id: "other-image", status: "completed", result: null, savedPath: path, revisedPrompt: null, failure: null });
    codex.end(helper.id);
    const done = manager.images.get(result.image.id);
    expect(done).toMatchObject({ workspaceId: workspace.id, status: "done" });
    expect(done.path!.startsWith(join(other, "images"))).toBe(true);
    expect(manager.images.file(work.id, done.relPath!, workspace.id).path).toBe(done.path);
    expect(() => manager.images.file(work.id, "../native.png", workspace.id)).toThrow(/밖/);
  });
  it("a Codex conversation draws itself: the engine gets the drawing instructions, the conversation shows the request", async () => {
    const { manager, codex, work, cwd } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    const result = await manager.images.draw(session.id, { requestId: "d1", brief: "파란 원 하나", templateId: "infographic", aspect: "landscape" });
    expect(result.image).toMatchObject({ status: "drawing", drawSessionId: session.id, originSessionId: session.id, template: "인포그래픽", templateId: "infographic" });
    const sent = codex.sent.at(-1)!;
    expect(sent.text.startsWith(DRAW_MARK)).toBe(true);
    expect(sent.text).toContain("Flat infographic");
    expect(sent.text).toContain("파란 원 하나\n\nLandscape composition");
    const request = manager.items(session.id).items.find((item) => item.kind === "user");
    expect(request).toMatchObject({ kind: "user", text: "파란 원 하나", draw: { template: "인포그래픽", aspect: "landscape" } });
    expect(images(manager, session.id)[0]?.image.status).toBe("drawing");

    // Codex saved the picture under its own home; the gateway copies it into the work folder.
    const home = tempDir("wb-codex-home-");
    writeFileSync(join(home, "ig_1.png"), png(120, 80));
    manager.sink.image?.(session.id, { id: "ig_1", status: "completed", result: null, savedPath: join(home, "ig_1.png"), revisedPrompt: "A blue circle", failure: null });
    codex.end(session.id);
    const [card] = images(manager, session.id);
    expect(card?.image).toMatchObject({ status: "done", width: 120, height: 80, revisedPrompt: "A blue circle" });
    expect(card?.image.relPath).toMatch(/^images\/\d{4}-\d{2}-\d{2}-파란-원-하나\.png$/);
    expect(readFileSync(join(cwd, card!.image.relPath!)).equals(png(120, 80))).toBe(true);
    // The same request id never draws twice.
    expect((await manager.images.draw(session.id, { requestId: "d1", brief: "파란 원 하나" })).duplicate).toBe(true);
    expect(codex.sent).toHaveLength(1);
  });

  it("a Claude conversation draws through the work's drawing session and keeps showing itself", async () => {
    const { manager, claude, codex, work } = setup();
    const chat = manager.createSession(work.id, { provider: "claude" });
    const result = await manager.images.draw(chat.id, { requestId: "d2", brief: "수업 표지", transparent: true });
    const helper = manager.snapshot().sessions.find((session) => session.provider === "codex")!;
    expect(helper.purpose).toBe("그림");
    expect(result.image).toMatchObject({ originSessionId: chat.id, drawSessionId: helper.id, transparent: true });
    // The work still shows the Claude conversation; Claude itself got nothing.
    expect(manager.snapshot().works.find((entry) => entry.id === work.id)?.activeSessionId).toBe(chat.id);
    expect(claude.sent).toHaveLength(0);
    expect(codex.sent[0]?.sessionId).toBe(helper.id);
    expect(codex.sent[0]?.text).toContain("transparent_background=true");
    const request = manager.items(helper.id).items.find((item) => item.kind === "user");
    expect(request).toMatchObject({ from: { sessionId: chat.id }, draw: { template: null } });
    expect(images(manager, chat.id)[0]?.image.status).toBe("drawing");

    // Codex sent the picture as data only.
    manager.sink.image?.(helper.id, { id: "ig_2", status: "completed", result: png(64, 96).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
    codex.end(helper.id);
    expect(images(manager, chat.id)[0]?.image).toMatchObject({ status: "done", width: 64, height: 96 });
    expect(images(manager, helper.id)[0]?.image.status).toBe("done");
    // Its reply is the picture already shown in the Claude conversation: not another "새 답".
    const seen = manager.snapshot().sessions.find((session) => session.id === helper.id)!;
    expect(seen.seenAt).not.toBeNull();
    expect(seen.unread).toBe(false);

    // The next drawing reuses the drawing session.
    await manager.images.draw(chat.id, { requestId: "d3", brief: "두 번째" });
    expect(codex.sent[1]?.sessionId).toBe(helper.id);
    expect(manager.snapshot().sessions.filter((session) => session.provider === "codex")).toHaveLength(1);
    // While it draws, another drawing waits its turn (0.6.2; it was refused before) — unless a new session is asked for.
    const queued = await manager.images.draw(chat.id, { requestId: "d4", brief: "세 번째" });
    expect(queued.image).toMatchObject({ status: "drawing", queued: true, drawSessionId: helper.id });
    expect(codex.sent).toHaveLength(2);
    const parallel = await manager.images.draw(chat.id, { requestId: "d5", brief: "세 번째", via: "new" });
    expect(parallel.image.drawSessionId).not.toBe(helper.id);
    // The drawing it waited for ends (without a picture): it goes to the same drawing session.
    codex.end(helper.id);
    expect(await until(() => codex.sent.length === 4)).toBe(true);
    expect(codex.sent[3]).toMatchObject({ sessionId: helper.id });
    expect(manager.images.get("d4").queued).toBeUndefined();
    // The new session is the work's drawing session from now on; a busy Codex conversation can
    // draw through it too.
    codex.end(parallel.image.drawSessionId);
    const coding = manager.createSession(work.id, { provider: "codex", purpose: "코딩" });
    await manager.send(coding.id, "busy", "일하는 중");
    expect((await manager.images.draw(coding.id, { requestId: "d6", brief: "네 번째", via: "helper" })).image.drawSessionId).toBe(parallel.image.drawSessionId);
  });

  it("a turn that ends without a picture, a usage limit and a restart all say why", async () => {
    const { manager, codex, work, dir, store } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    await manager.images.draw(session.id, { requestId: "e1", brief: "그림 없이 끝남" });
    codex.end(session.id);
    expect(images(manager, session.id)[0]?.image).toMatchObject({ status: "failed", error: expect.stringContaining("그림 없이") });

    await manager.images.draw(session.id, { requestId: "e2", brief: "한도" });
    manager.sink.image?.(session.id, { id: "ig_9", status: "failed", result: null, savedPath: null, revisedPrompt: null, failure: { type: "usageLimitExceeded", resetsAt: 1_900_000_000 } });
    codex.end(session.id);
    expect(manager.images.get("e2")).toMatchObject({ status: "failed", error: expect.stringContaining("한도") });

    await manager.images.draw(session.id, { requestId: "e3", brief: "다시 시작" });
    store.close();
    const again = new SessionManager(new Store(join(dir, "state.sqlite")), new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
    expect(again.images.get("e3")).toMatchObject({ status: "failed", error: expect.stringContaining("다시 시작") });
    expect(again.items(session.id).items.find((item): item is ImageItem => item.kind === "image" && item.image.id === "e3")?.image.status).toBe("failed");
  });

  it("the work's drawing session takes drawings one after another in a bounded line (0.6.2)", async () => {
    const { manager, codex, work, dir, store } = setup();
    const chat = manager.createSession(work.id, { provider: "claude" });
    const helper = (await manager.images.draw(chat.id, { requestId: "q0", brief: "첫째" })).image.drawSessionId;
    manager.images.queueLimit = 2;
    for (const n of [1, 2]) expect((await manager.images.draw(chat.id, { requestId: `q${n}`, brief: `${n}번째` })).image).toMatchObject({ queued: true, drawSessionId: helper });
    await expect(manager.images.draw(chat.id, { requestId: "q3", brief: "셋째" })).rejects.toThrow(/2장이 이미 기다립니다/);
    // "다시 그리기" names the drawing session itself: it waits too (the line is full, so here it is refused the same way).
    await expect(manager.images.draw(chat.id, { requestId: "q3b", brief: "다시", via: helper })).rejects.toThrow(/기다립니다/);
    expect(codex.sent).toHaveLength(1);
    // The cards say which wait; the drawing session has no card of a drawing before its turn.
    expect(images(manager, chat.id).map((item) => [item.image.id, item.image.queued ?? false])).toEqual([["q0", false], ["q1", true], ["q2", true]]);
    expect(images(manager, helper).map((item) => item.image.id)).toEqual(["q0"]);

    // The first is drawn: the next goes, in order.
    manager.sink.image?.(helper, { id: "ig_q0", status: "completed", result: png(8, 8).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
    codex.end(helper);
    expect(await until(() => codex.sent.length === 2)).toBe(true);
    expect(codex.sent[1]!.text).toContain("1번째");
    expect(images(manager, helper).map((item) => item.image.id)).toEqual(["q0", "q1"]);

    // One that waits too long fails with why, and never reaches the drawing session.
    manager.images.queueWaitMs = 0;
    expect(await until(() => manager.images.get("q2").status === "failed", 3_000)).toBe(true);
    expect(manager.images.get("q2")).toMatchObject({ error: expect.stringContaining("오래 끝나지 않아") });
    expect(manager.images.get("q2").queued).toBeUndefined();
    expect(images(manager, helper).map((item) => item.image.id)).toEqual(["q0", "q1"]);

    // A drawing still waiting when the app stops says so after the restart (in the conversation that asked).
    manager.images.queueWaitMs = 600_000;
    await manager.images.draw(chat.id, { requestId: "q4", brief: "넷째" });
    store.close();
    const again = new SessionManager(new Store(join(dir, "state.sqlite")), new EventBus(), { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dir, "works"), dataDir: dir });
    expect(again.images.get("q4")).toMatchObject({ status: "failed", error: expect.stringContaining("다시 시작") });
    expect(again.images.get("q4").queued).toBeUndefined();
  });

  it("a busy Codex conversation does not take a drawing, and nothing is steered in", async () => {
    const { manager, work } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    await manager.send(session.id, "busy", "일하는 중");
    await expect(manager.images.draw(session.id, { requestId: "b1", brief: "원" })).rejects.toThrow(/일하는 중/);
    await expect(manager.send(session.id, "b2", "원", [], null, null, "auto", { engineText: "x" })).rejects.toThrow(/일하는 중/);
  });

  it("serves picture files only from inside the work folder", () => {
    const { manager, work, cwd, dir } = setup();
    mkdirSync(join(cwd, "images"));
    writeFileSync(join(cwd, "images", "a.png"), png(4, 4));
    writeFileSync(join(dir, "outside.png"), png(4, 4));
    symlinkSync(join(dir, "outside.png"), join(cwd, "images", "link.png"));
    writeFileSync(join(cwd, "notes.md"), "# x");
    expect(manager.images.file(work.id, "images/a.png")).toMatchObject({ type: "image/png" });
    expect(manager.images.file(work.id, join(cwd, "images", "a.png")).path).toBe(join(cwd, "images", "a.png"));
    expect(() => manager.images.file(work.id, "../outside.png")).toThrow(/밖/);
    expect(() => manager.images.file(work.id, "images/link.png")).toThrow(/밖/);
    expect(() => manager.images.file(work.id, "notes.md")).toThrow(/그림 파일/);
    expect(() => manager.images.file(work.id, "images/none.png")).toThrow(/없습니다/);
    expect(existsSync(join(cwd, "images"))).toBe(true);
    expect(readdirSync(join(cwd, "images")).sort()).toEqual(["a.png", "link.png"]);
  });

  it("a picture Codex draws on its own (asked in words) also lands in the work folder", () => {
    const { manager, work, cwd } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    manager.sink.image?.(session.id, { id: "ig_own", status: "completed", result: png(10, 10).toString("base64"), savedPath: null, revisedPrompt: "A small cat icon\nflat", failure: null });
    const [card] = images(manager, session.id);
    expect(card?.image).toMatchObject({ id: "codex:ig_own", status: "done", brief: "A small cat icon" });
    expect(existsSync(join(cwd, card!.image.relPath!))).toBe(true);
    // The same item reported twice makes one card.
    manager.sink.image?.(session.id, { id: "ig_own", status: "completed", result: png(10, 10).toString("base64"), savedPath: null, revisedPrompt: null, failure: null });
    expect(images(manager, session.id)).toHaveLength(1);
  });
});

describe("pictures agy draws itself (0.6.3 G2)", () => {
  // A JPEG with a start-of-frame segment (3×2), enough for the sniff and the size.
  const jpeg = () => Buffer.from("ffd8ffe000104a46494600010100000100010000ffc0001108000200030301220002110103110100ffd9", "hex");
  const gemini = () => {
    const env = setup();
    const engine = new Engine("gemini", () => env.manager.sink);
    env.manager.registerAdapter(engine);
    const session = env.manager.createSession(env.work.id, { provider: "gemini" });
    const brain = join(env.dir, "brain");
    mkdirSync(brain, { recursive: true });
    const saved = (name: string, data: Buffer) => { const path = join(brain, name); writeFileSync(path, data); return path; };
    const picture = (name: string, data: Buffer) => env.manager.sink.image?.(session.id, { id: `brain:acp-1:${name}`, status: "completed", result: null, savedPath: saved(name, data), revisedPrompt: null, failure: null });
    return { ...env, engine, session, picture, saved };
  };

  it("gemini drawing card fills with the picture", () => {
    const { manager, session, picture, cwd } = gemini();
    manager.sink.drawing?.(session.id, { key: "call_1", brief: "A blue paper airplane icon" });
    let [card] = images(manager, session.id);
    expect(card?.image).toMatchObject({ status: "drawing", engine: "gemini", brief: "A blue paper airplane icon", originSessionId: session.id, drawSessionId: session.id });
    picture("paper_airplane_1796912306784.png", png(12, 12));
    [card] = images(manager, session.id);
    expect(images(manager, session.id)).toHaveLength(1);
    expect(card?.image).toMatchObject({ status: "done", engine: "gemini", width: 12, height: 12 });
    expect(card!.image.relPath).toMatch(/^images[\\/].+\.png$/);
    expect(readFileSync(join(cwd, card!.image.relPath!))).toEqual(png(12, 12));
    // agy's own file stays where it was.
    expect(readdirSync(join(cwd, "..", "brain"))).toContain("paper_airplane_1796912306784.png");
  });

  it("0.6.4 G3: a picture drawn without a drawing step is named by what was asked, not by a fixed label", () => {
    const { manager, session, saved } = gemini();
    manager.sink.image?.(session.id, { id: "brain:acp-1:night_1797390461701.jpg", status: "completed", result: null, savedPath: saved("night_1797390461701.jpg", jpeg()), revisedPrompt: null, failure: null, brief: "방금 그림에서 배경만 밤하늘로 바꿔줘.\n둘째 줄" });
    const [card] = images(manager, session.id);
    expect(card?.image).toMatchObject({ status: "done", engine: "gemini", brief: "방금 그림에서 배경만 밤하늘로 바꿔줘." });
    expect(card!.image.relPath).toMatch(/밤하늘/);
  });

  it("jpg picture keeps its kind", () => {
    const { manager, session, picture } = gemini();
    picture("hello_poster_1796912442699.jpg", jpeg());
    const [card] = images(manager, session.id);
    expect(card?.image).toMatchObject({ status: "done", engine: "gemini", brief: "Gemini가 그린 그림", width: 3, height: 2 });
    expect(card!.image.relPath).toMatch(/\.jpg$/);
  });

  it("fifth picture onward goes into one bundle card, and a new turn starts over", () => {
    const { manager, session, picture, engine, cwd } = gemini();
    for (let index = 1; index <= 6; index += 1) picture(`pic_${index}.png`, png(index + 1, index + 1));
    const cards = images(manager, session.id);
    expect(cards).toHaveLength(5);
    expect(cards.slice(0, 4).every((card) => card.image.status === "done" && !card.image.more?.length)).toBe(true);
    expect(cards[4]!.image.more).toHaveLength(1);
    expect(readdirSync(join(cwd, "images"))).toHaveLength(6);
    engine.end(session.id);
    picture("pic_7.png", png(9, 9));
    expect(images(manager, session.id)).toHaveLength(6);
    expect(images(manager, session.id)[5]!.image.more).toBeUndefined();
  });

  it("same picture twice is one card, and an identical file already in images is reused", () => {
    const { manager, session, picture, cwd } = gemini();
    mkdirSync(join(cwd, "images"));
    writeFileSync(join(cwd, "images", "already.png"), png(5, 5));
    picture("a_1.png", png(5, 5));
    picture("b_2.png", png(5, 5));
    const cards = images(manager, session.id);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.image.relPath).toBe(join("images", "already.png"));
    expect(readdirSync(join(cwd, "images"))).toEqual(["already.png"]);
  });

  it("drawings that got no picture say why; a drawn one stays drawn", () => {
    const { manager, session, picture } = gemini();
    manager.sink.drawing?.(session.id, { key: "call_1", brief: "first" });
    manager.sink.drawing?.(session.id, { key: "call_2", brief: "second" });
    picture("one_1.png", png(4, 4));
    manager.sink.drawingsEnded?.(session.id, ["call_1", "call_2"], "Gemini 사용 한도에 걸려 그리지 못했습니다. 남은 Gemini 한도 0%");
    const cards = images(manager, session.id);
    expect(cards.map((card) => card.image.status)).toEqual(["done", "failed"]);
    expect(cards[1]!.image.error).toBe("Gemini 사용 한도에 걸려 그리지 못했습니다. 남은 Gemini 한도 0%");
    // The same drawing reported again draws no second card.
    manager.sink.drawing?.(session.id, { key: "call_2", brief: "second" });
    expect(images(manager, session.id)).toHaveLength(2);
  });
});

describe("the engine that draws (0.6.3 G3)", () => {
  const kit = () => {
    const env = setup();
    const gemini = new Engine("gemini", () => env.manager.sink);
    // Switched on in 설정 › AI 엔진 › Gemini (Gemini draws only then).
    gemini.current = { ...gemini.current, gemini: { googleOptIn: true } as ProviderStatus["gemini"] };
    env.manager.registerAdapter(gemini);
    return { ...env, gemini };
  };
  const helper = (manager: SessionManager, provider: Provider) => manager.snapshot().sessions.find((session) => session.provider === provider && session.purpose === "그림");

  it("claude with both engines asks once and remembers", async () => {
    const { manager, gemini, codex, work } = kit();
    const chat = manager.createSession(work.id, { provider: "claude" });
    const asked = await manager.images.draw(chat.id, { requestId: "r1", brief: "고양이", via: null });
    expect(asked.image).toMatchObject({ status: "drawing", pick: { why: "ask", engines: ["gemini", "codex"] } });
    expect(gemini.sent).toHaveLength(0);
    expect(codex.sent).toHaveLength(0);
    expect(images(manager, chat.id)[0]?.image.pick?.why).toBe("ask");
    const picked = await manager.images.pickEngine("r1", "gemini");
    expect(picked.pick).toBeUndefined();
    expect(picked.engine).toBe("gemini");
    const drawer = helper(manager, "gemini")!;
    expect(picked.drawSessionId).toBe(drawer.id);
    expect(gemini.sent[0]?.text).toContain("그림을 만든 뒤 파일을 검사하거나 옮기거나 복사하지 마세요");
    expect(gemini.sent[0]?.text).not.toContain("image_gen");
    expect(manager.enginePrefs.drawEngine().claude).toBe("gemini");
    // Asked again: no question, Gemini draws.
    gemini.end(drawer.id);
    const again = await manager.images.draw(chat.id, { requestId: "r2", brief: "강아지", via: null });
    expect(again.image.pick).toBeUndefined();
    expect(again.image.drawSessionId).toBe(drawer.id);
  });

  it("common gemini draws codex conversation pictures through a gemini helper", async () => {
    const { manager, gemini, codex, work, dir } = kit();
    manager.enginePrefs.setDrawEngine({ common: "gemini" });
    const coding = manager.createSession(work.id, { provider: "codex", purpose: "코딩" });
    const drawn = await manager.images.draw(coding.id, { requestId: "r1", brief: "구조도", via: null });
    const drawer = helper(manager, "gemini")!;
    expect(drawn.image).toMatchObject({ drawSessionId: drawer.id, engine: "gemini", originSessionId: coding.id });
    expect(codex.sent).toHaveLength(0);
    expect(gemini.sent[0]?.sessionId).toBe(drawer.id);
    const path = join(dir, "brain-pic.png");
    writeFileSync(path, png(8, 8));
    manager.sink.image?.(drawer.id, { id: "brain:x:brain-pic.png", status: "completed", result: null, savedPath: path, revisedPrompt: null, failure: null });
    expect(images(manager, coding.id)[0]?.image).toMatchObject({ status: "done", engine: "gemini", width: 8 });
  });

  it("codex override draws with gpt image", async () => {
    const { manager, gemini, codex, work } = kit();
    manager.enginePrefs.setDrawEngine({ common: "gemini" });
    const coding = manager.createSession(work.id, { provider: "codex", purpose: "코딩" });
    const drawn = await manager.images.draw(coding.id, { requestId: "r1", brief: "구조도", via: null, engine: "codex" });
    expect(drawn.image.drawSessionId).toBe(coding.id);
    expect(drawn.image.engine).toBeUndefined();
    expect(codex.sent[0]?.text).toContain("image_gen");
    expect(gemini.sent).toHaveLength(0);
  });

  it("unavailable engine asks before using the other, and keeps the setting", async () => {
    const { manager, gemini, codex, work } = kit();
    manager.enginePrefs.setDrawEngine({ common: "gemini" });
    gemini.current = { ...gemini.current, installed: false };
    const chat = manager.createSession(work.id, { provider: "claude" });
    const asked = await manager.images.draw(chat.id, { requestId: "r1", brief: "고양이", via: null });
    expect(asked.image.pick).toMatchObject({ why: "unavailable", wanted: "gemini", engines: ["codex"] });
    expect(asked.image.pick?.detail).toContain("Gemini(agy)가 없어");
    await expect(manager.images.pickEngine("r1", "gemini")).rejects.toThrow();
    const picked = await manager.images.pickEngine("r1", "codex");
    expect(picked.drawSessionId).toBe(helper(manager, "codex")!.id);
    expect(codex.sent).toHaveLength(1);
    expect(manager.enginePrefs.drawEngine()).toMatchObject({ common: "gemini", claude: "common" });
  });

  it("nobody can draw: the request is refused with why", async () => {
    const { manager, gemini, codex, work } = kit();
    gemini.current = { ...gemini.current, installed: false };
    codex.current = { ...codex.current, installed: false };
    const chat = manager.createSession(work.id, { provider: "claude" });
    await expect(manager.images.draw(chat.id, { requestId: "r1", brief: "고양이", via: null })).rejects.toThrow(/그림을 그릴 수 있는 엔진이 없습니다/);
  });
});

describe("layers from Flow (0.6.3 G4)", () => {
  it("layers go into images/<stem>-layers/ and onto the card", () => {
    const { manager, work, cwd } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    manager.sink.image?.(session.id, { id: "ig_1", status: "completed", result: png(10, 10).toString("base64"), savedPath: null, revisedPrompt: "Poster", failure: null });
    const card = images(manager, session.id)[0]!.image;
    const stem = card.relPath!.split(/[\\/]/).pop()!.replace(/\.png$/, "");
    manager.images.importLayer(card.id, "background.png", png(10, 10));
    manager.images.importLayer(card.id, "background.png", png(11, 11));
    const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"></svg>');
    const after = manager.images.importLayer(card.id, "../../text layer.svg", svg);
    expect(after.layers?.map((layer) => [layer.name, layer.kind])).toEqual([["background.png", "raster"], ["background-2.png", "raster"], ["text-layer.svg", "svg"]]);
    expect(readdirSync(join(cwd, "images", `${stem}-layers`)).sort()).toEqual(["background-2.png", "background.png", "text-layer.svg"]);
    expect(after.layers![1]).toMatchObject({ width: 11, height: 11, relPath: join("images", `${stem}-layers`, "background-2.png") });
    expect(images(manager, session.id)[0]!.image.layers).toHaveLength(3);
    // Not a picture: refused; nothing written.
    expect(() => manager.images.importLayer(card.id, "notes.txt", Buffer.from("hello"))).toThrow(/그림 파일/);
    expect(readdirSync(join(cwd, "images", `${stem}-layers`))).toHaveLength(3);
  });

  it("takes layers only for a drawn picture, and at most forty", () => {
    const { manager, work } = setup();
    const session = manager.createSession(work.id, { provider: "codex" });
    manager.sink.image?.(session.id, { id: "ig_2", status: "failed", result: null, savedPath: null, revisedPrompt: null, failure: null });
    expect(() => manager.images.importLayer(images(manager, session.id)[0]!.image.id, "a.png", png(2, 2))).toThrow(/다 그린 그림/);
    manager.sink.image?.(session.id, { id: "ig_3", status: "completed", result: png(3, 3).toString("base64"), savedPath: null, revisedPrompt: "x", failure: null });
    const id = images(manager, session.id)[1]!.image.id;
    for (let index = 0; index < 40; index += 1) manager.images.importLayer(id, `l${index}.png`, png(2, 2));
    expect(() => manager.images.importLayer(id, "one-more.png", png(2, 2))).toThrow(/40장/);
  });
});

describe("final review fixes (0.6.3)", () => {
  const kit = (geminiOn = true) => {
    const env = setup();
    const gemini = new Engine("gemini", () => env.manager.sink);
    gemini.current = { ...gemini.current, gemini: { googleOptIn: geminiOn } as ProviderStatus["gemini"] };
    env.manager.registerAdapter(gemini);
    return { ...env, gemini };
  };

  it("a quota reason reaches a drawing Workbench sent to Gemini", async () => {
    const { manager, codex, work } = kit();
    codex.current = { ...codex.current, installed: false };
    const chat = manager.createSession(work.id, { provider: "claude" });
    const drawn = await manager.images.draw(chat.id, { requestId: "r1", brief: "고양이", via: null });
    const helper = manager.snapshot().sessions.find((session) => session.id === drawn.image.drawSessionId)!;
    expect(helper.provider).toBe("gemini");
    manager.sink.upsertItem(helper.id, { kind: "turnEnd", id: "end:h1", status: "failed", durationMs: 10, at: Date.now() });
    expect(manager.images.get("r1").status).toBe("failed");
    manager.sink.drawingsEnded?.(helper.id, [], "Gemini 사용 한도에 걸려 그리지 못했습니다. 남은 Gemini 한도 0%.");
    expect(manager.images.get("r1").error).toBe("Gemini 사용 한도에 걸려 그리지 못했습니다. 남은 Gemini 한도 0%.");
  });

  it("a set engine that cannot draw, with no other that can, is refused with why (no card without buttons)", async () => {
    const { manager, gemini, codex, work } = kit();
    manager.enginePrefs.setDrawEngine({ common: "gemini" });
    gemini.current = { ...gemini.current, loggedIn: false };
    codex.current = { ...codex.current, installed: false };
    const chat = manager.createSession(work.id, { provider: "claude" });
    await expect(manager.images.draw(chat.id, { requestId: "r1", brief: "고양이", via: null })).rejects.toThrow(/agy에 로그인하지 않아/);
    expect(images(manager, chat.id)).toHaveLength(0);
  });

  it("a pick that cannot be sent keeps its buttons", async () => {
    const { manager, gemini, work } = kit();
    manager.enginePrefs.setDrawEngine({ common: "gemini" });
    gemini.current = { ...gemini.current, installed: false };
    const coding = manager.createSession(work.id, { provider: "codex", purpose: "코딩" });
    const asked = await manager.images.draw(coding.id, { requestId: "r1", brief: "구조도", via: null });
    expect(asked.image.pick).toMatchObject({ why: "unavailable", engines: ["codex"] });
    manager.sink.updateSession(coding.id, { status: "running" });
    await expect(manager.images.pickEngine("r1", "codex")).rejects.toThrow();
    expect(manager.images.get("r1")).toMatchObject({ status: "drawing", pick: { why: "unavailable" } });
  });

  it("a new turn's picture never fills the last turn's drawing card", () => {
    const { manager, gemini, work, dir } = kit();
    const session = manager.createSession(work.id, { provider: "gemini" });
    manager.sink.drawing?.(session.id, { key: "old", brief: "이전 턴" });
    gemini.end(session.id);
    const path = join(dir, "next.png");
    writeFileSync(path, png(6, 6));
    manager.sink.image?.(session.id, { id: "brain:x:next.png", status: "completed", result: null, savedPath: path, revisedPrompt: null, failure: null });
    const cards = images(manager, session.id);
    expect(cards.map((card) => card.image.status)).toEqual(["drawing", "done"]);
  });

  it("a picture that cannot be read does not take a drawing card", () => {
    const { manager, work, dir } = kit();
    const session = manager.createSession(work.id, { provider: "gemini" });
    manager.sink.drawing?.(session.id, { key: "k1", brief: "그림" });
    manager.sink.image?.(session.id, { id: "acp-link:missing", status: "completed", result: null, savedPath: join(dir, "missing.png"), revisedPrompt: null, failure: null });
    expect(images(manager, session.id).map((card) => card.image.status)).toEqual(["drawing"]);
  });
});
