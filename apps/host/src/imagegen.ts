import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  BUILT_IN_IMAGE_TEMPLATES,
  DRAW_ENGINE_LABEL,
  PROVIDER_LABEL,
  assembleImagePrompt,
  drawingInstruction,
  geminiDrawingInstruction,
  imageFileName,
  isImageAspect,
  type CreateSessionRequest,
  type DrawEngine,
  type DrawRequest,
  type DrawResult,
  type ImageInfo,
  type ImageLayer,
  type ImageMore,
  type ImageTemplate,
  type ImageTemplates,
  type Provider,
  type RequestDraw,
  type SendResult,
  type Session,
  type TranscriptItem,
  type Work,
} from "@workbench/contracts";
import { resolveFor, type DrawEngines } from "./draw-engines.ts";
import { HttpError } from "./errors.ts";
import type { EngineImage } from "./providers/types.ts";

// "그림": pictures drawn with GPT Image through Codex's built-in image tool, on the user's ChatGPT
// login (no API key). A drawing is one Codex turn told to call the tool once with a prompt built
// from a template, the request and standing rules. Codex saves the picture under its own home;
// the gateway copies it into the work folder (images/<date>-<slug>.png) and shows it as a card in
// the conversation that asked — also when that is a Claude conversation, which draws through a
// Codex session of the same work.
// (0.6.2 B3) A Claude or Gemini conversation's engine asks for a drawing itself (`workbench-draw`, draw-tool.ts), and the
// work's drawing session takes drawings one after another: a drawing that comes while it draws waits for it (bounded in
// number and time) instead of being refused.

/** What drawing needs from the session manager (sessions.ts wires it). */
export type ImageHost = {
  session(id: string): Session | undefined;
  work(id: string, workspaceId?: string): Work | undefined;
  sessions(): Session[];
  /** A new session that does not become the one the work shows. */
  createSession(workId: string, request: CreateSessionRequest): Session;
  /** A request whose engine text (the drawing instructions) differs from what the conversation shows. */
  send(sessionId: string, requestId: string, text: string, from: { sessionId: string; label: string } | null, options: { engineText: string; draw: RequestDraw }): Promise<SendResult>;
  upsertItem(sessionId: string, item: TranscriptItem): void;
  /** The session's latest reply counts as looked at. */
  markSeen(sessionId: string): void;
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
  /** (0.6.3 G3) 설정 › 그림을 그릴 엔진 and what each engine can do now. */
  drawEngines(): DrawEngines;
  /** (0.6.3 G3) The person's pick when asked (both engines could draw): kept as that conversation engine's value. */
  rememberEngine(provider: Provider, engine: DrawEngine): void;
};

export type ImageKind = "png" | "jpg" | "webp" | "gif";

export const IMAGE_MIME: Record<ImageKind, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" };

const EXTENSIONS: Record<string, ImageKind> = { ".png": "png", ".jpg": "jpg", ".jpeg": "jpg", ".webp": "webp", ".gif": "gif" };

const JOBS_KEY = "imagegen.jobs";
const MAX_JOBS = 300;
const MAX_IMAGE_BYTES = 60_000_000;
/** Name of the session that draws for a work's other conversations (a Codex one; 0.6.3 also a Gemini one). */
export const HELPER_PURPOSE = "그림";

const free = (session: Session) => session.status === "idle" || session.status === "error";

/** What the bytes are, by their first bytes (never by a name an engine chose). */
export function sniffImage(data: Buffer): ImageKind | null {
  if (data.length >= 8 && data.readUInt32BE(0) === 0x89504e47 && data.readUInt32BE(4) === 0x0d0a1a0a) return "png";
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "jpg";
  if (data.length >= 12 && data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (data.length >= 10 && data.toString("latin1", 0, 4) === "GIF8") return "gif";
  return null;
}

/** Pixel size from the file header (no decoding). */
export function imageSize(data: Buffer, kind: ImageKind): { width: number; height: number } | null {
  try {
    if (kind === "png") return data.length >= 24 ? { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } : null;
    if (kind === "gif") return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
    if (kind === "webp") {
      const chunk = data.toString("latin1", 12, 16);
      if (chunk === "VP8X") return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
      if (chunk === "VP8 ") return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L") {
        const bits = data.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    // JPEG: the first start-of-frame segment.
    let at = 2;
    while (at + 9 < data.length) {
      if (data[at] !== 0xff) {
        at += 1;
        continue;
      }
      const marker = data[at + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: data.readUInt16BE(at + 7), height: data.readUInt16BE(at + 5) };
      }
      at += 2 + data.readUInt16BE(at + 2);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The picture's bytes: the file Codex saved (under its own home) when it is there and is an image,
 * else the base64 data it sent with the item (bare or as a data URL).
 */
export function engineImageBytes(image: Pick<EngineImage, "result" | "savedPath">): { data: Buffer; kind: ImageKind; source: "savedPath" | "result" } | null {
  if (image.savedPath && isAbsolute(image.savedPath)) {
    try {
      if (statSync(image.savedPath).size <= MAX_IMAGE_BYTES) {
        const data = readFileSync(image.savedPath);
        const kind = sniffImage(data);
        if (kind) return { data, kind, source: "savedPath" };
      }
    } catch {
      // Gone or unreadable: the data sent with the item is the other copy.
    }
  }
  const raw = image.result?.trim();
  if (raw) {
    const base64 = raw.startsWith("data:") ? raw.slice(raw.indexOf(",") + 1) : raw;
    if (/^[A-Za-z0-9+/=_-]+$/.test(base64.slice(0, 400).replace(/\s+/g, ""))) {
      const data = Buffer.from(base64, "base64");
      const kind = data.length <= MAX_IMAGE_BYTES ? sniffImage(data) : null;
      if (kind) return { data, kind, source: "result" };
    }
  }
  return null;
}

/** A free file in `<cwd>/images/`: `<date>-<slug>.<ext>`, then `-2`, `-3`, … (never overwrites). */
export function reserveImagePath(cwd: string, brief: string, at: number, kind: ImageKind) {
  const folder = join(cwd, "images");
  const name = imageFileName(brief, at, kind);
  const stem = name.slice(0, -(kind.length + 1));
  let path = join(folder, name);
  for (let index = 2; existsSync(path); index += 1) {
    if (index > 999) throw new HttpError(409, "name_taken", "같은 이름의 그림이 너무 많습니다.");
    path = join(folder, `${stem}-${index}.${kind}`);
  }
  return path;
}

/** A drawing request from the HTTP body, every field checked. */
export function parseDrawRequest(body: Record<string, unknown>): DrawRequest {
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
  return {
    requestId: text(body.requestId) ?? "",
    brief: typeof body.brief === "string" ? body.brief : "",
    templateId: text(body.templateId),
    aspect: isImageAspect(body.aspect) ? body.aspect : "auto",
    transparent: body.transparent === true,
    via: text(body.via),
    insertInto: text(body.insertInto),
    // (0.6.3 G3) The switch's engine for this one picture.
    engine: body.engine === "gemini" || body.engine === "codex" ? body.engine : null,
  };
}

/** The user's own templates and rules, kept clean; `strict` rejects what it would otherwise drop. */
export function cleanTemplates(value: unknown, strict: boolean): { templates: ImageTemplate[]; rules: string } {
  const fail = (message: string) => {
    if (strict) throw new HttpError(400, "invalid_templates", message);
  };
  const record = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const builtIn = new Set(BUILT_IN_IMAGE_TEMPLATES.map((template) => template.id));
  const templates: ImageTemplate[] = [];
  const ids = new Set<string>();
  for (const entry of Array.isArray(record.templates) ? record.templates : []) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    if (raw.builtIn === true || (typeof raw.id === "string" && builtIn.has(raw.id))) continue;
    const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 40) : "";
    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
    if (!name || !prompt) {
      fail("템플릿에는 이름과 내용이 있어야 합니다.");
      continue;
    }
    if (prompt.length > 4000) {
      fail(`템플릿 「${name}」이(가) 너무 깁니다(4000자까지).`);
      continue;
    }
    let id = typeof raw.id === "string" && /^[\w-]{1,60}$/.test(raw.id) ? raw.id : "";
    if (!id || ids.has(id)) id = `tpl-${randomBytes(5).toString("hex")}`;
    ids.add(id);
    templates.push({ id, name, prompt });
  }
  if (templates.length > 50) {
    fail("템플릿은 50개까지 둘 수 있습니다.");
    templates.length = 50;
  }
  let rules = typeof record.rules === "string" ? record.rules.trim() : "";
  if (rules.length > 2000) {
    fail("항상 붙일 규칙이 너무 깁니다(2000자까지).");
    rules = rules.slice(0, 2000);
  }
  return { templates, rules };
}

function failureText(failure: EngineImage["failure"], label = "Codex") {
  if (failure?.type === "usageLimitExceeded") {
    const resets = failure.resetsAt ? (failure.resetsAt < 1e12 ? failure.resetsAt * 1000 : failure.resetsAt) : null;
    const when = resets ? ` ${new Date(resets).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}부터 다시 그릴 수 있습니다.` : "";
    return `이미지 생성 한도를 다 써서 그리지 못했습니다.${when}`;
  }
  return `${label}가 그림을 그리지 못했습니다.`;
}

/** (0.6.3 G4) Layers one card may hold. */
const MAX_LAYERS = 40;

/** (0.6.3 G4) The picture's folder relative to the work folder ("images" for every picture Workbench saved). */
function dirnameOf(path: string, cwd: string) {
  const way = relative(cwd, path);
  const parts = way.split(/[\\/]/);
  return parts.length > 1 && !way.startsWith("..") ? parts.slice(0, -1).join(sep) : "images";
}

/** (0.6.3) A turn shows its pictures as cards up to this many; the rest go into one bundle card. */
export const MAX_TURN_CARDS = 4;

/** (0.6.3) The pictures of the turn running in a session: its cards, its bundle card, the pictures it already has. */
type TurnPictures = { cards: number; bundle: string | null; hashes: Set<string> };

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** (0.6.3) A file right in `folder` with exactly these bytes (the same size first, then the hash), or null. */
function sameFile(folder: string, data: Buffer, hash: string): string | null {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  for (const name of names.sort()) {
    const path = join(folder, name);
    try {
      const stat = statSync(path);
      if (stat.isFile() && stat.size === data.length && sha256(readFileSync(path)) === hash) return path;
    } catch {
      // Gone or unreadable: not the same file.
    }
  }
  return null;
}

const firstLine = (text: string | null) => (text?.split("\n").find((line) => line.trim()) ?? "").trim().slice(0, 80);

export class ImageGen {
  private readonly host: ImageHost;
  private readonly templatesFile: string;
  private readonly jobs = new Map<string, ImageInfo>();
  /** workId -> the Codex session that draws for the work's Claude conversations */
  private readonly helpers = new Map<string, string>();
  /** (0.6.3 G3) workId (or workspace) -> the Gemini session that draws for the work's other conversations */
  private readonly geminiHelpers = new Map<string, string>();
  /** Codex session -> the drawing its running turn is for */
  private readonly turns = new Map<string, string>();
  /** Image items of the engine already taken (a repeated notification draws no second card) */
  private readonly handled = new Set<string>();
  /** (0.6.2) Drawing session -> the drawings waiting for it, oldest first. */
  private readonly waiting = new Map<string, string[]>();
  private waitTimer: NodeJS.Timeout | null = null;
  /** (0.6.2) Drawing -> whoever waits for it to end (workbench-draw). */
  private readonly settlers = new Map<string, Set<() => void>>();
  /** (0.6.2) Drawing -> the further pictures its turn drew (the image tool called again). */
  private readonly extras = new Map<string, string[]>();
  /** (0.6.3) Session -> the cards its engine started on its own (agy's image subagent) still waiting for a picture. */
  private readonly open = new Map<string, string[]>();
  /** (0.6.3) Session -> the pictures of the turn it runs (cards, bundle, content hashes). */
  private readonly turnPictures = new Map<string, TurnPictures>();
  /** How many drawings may wait for one drawing session, how long one may wait, how often the line is looked at. */
  queueLimit = 4;
  queueWaitMs = 10 * 60_000;
  queueTickMs = 500;

  constructor(host: ImageHost, dataDir: string) {
    this.host = host;
    this.templatesFile = join(dataDir, "image-templates.json");
    try {
      const saved = JSON.parse(host.getMeta(JOBS_KEY) ?? "null") as { jobs?: ImageInfo[]; helpers?: Record<string, string>; geminiHelpers?: Record<string, string> } | null;
      for (const job of saved?.jobs ?? []) this.jobs.set(job.id, job);
      for (const [workId, sessionId] of Object.entries(saved?.helpers ?? {})) this.helpers.set(workId, sessionId);
      for (const [workId, sessionId] of Object.entries(saved?.geminiHelpers ?? {})) this.geminiHelpers.set(workId, sessionId);
    } catch {
      // A damaged record starts over; the pictures stay in the work folders and conversations.
    }
  }

  /** After a restart nothing is drawing any more: both cards say so. */
  recover() {
    for (const job of [...this.jobs.values()]) {
      if (job.status === "drawing") this.finish(job.id, { status: "failed", error: "앱이 다시 시작되어 그림을 받지 못했습니다. 다시 그려 주세요." });
    }
  }

  /** Built-in templates, then the user's own (kept in the gateway's data folder), and the standing rules. */
  templates(): ImageTemplates {
    let saved = { templates: [] as ImageTemplate[], rules: "" };
    try {
      saved = cleanTemplates(JSON.parse(readFileSync(this.templatesFile, "utf8")), false);
    } catch {
      // No file yet, or one that cannot be read: built-ins only.
    }
    return { templates: [...BUILT_IN_IMAGE_TEMPLATES, ...saved.templates], rules: saved.rules };
  }

  /** Replace the user's templates and rules (built-ins are not stored and cannot be changed). */
  saveTemplates(value: unknown): ImageTemplates {
    const clean = cleanTemplates(value, true);
    const temporary = `${this.templatesFile}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version: 1, ...clean }, null, 2)}\n`);
    renameSync(temporary, this.templatesFile);
    return this.templates();
  }

  get(id: string): ImageInfo {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, "image_not_found", "그림을 찾지 못했습니다.");
    return job;
  }

  /** (0.6.2) The drawings a conversation asked for that are still drawing (or waiting to). */
  drawing(originId: string): ImageInfo[] {
    return [...this.jobs.values()].filter((job) => job.originSessionId === originId && job.status === "drawing");
  }

  /** (0.6.2) A drawing and the further pictures its turn drew, as they are now. */
  pictures(id: string): ImageInfo[] {
    const job = this.jobs.get(id);
    return job ? [job, ...(this.extras.get(id) ?? []).flatMap((extra) => this.jobs.get(extra) ?? [])] : [];
  }

  /** (0.6.2) The drawing once it is drawn or failed, or as it is after `ms` (still drawing). */
  settle(id: string, ms: number): Promise<ImageInfo> {
    const job = this.get(id);
    if (job.status !== "drawing" || ms <= 0) return Promise.resolve(job);
    return new Promise((resolve) => {
      const waiters = this.settlers.get(id) ?? new Set<() => void>();
      this.settlers.set(id, waiters);
      const done = () => {
        clearTimeout(timer);
        waiters.delete(done);
        if (!waiters.size && this.settlers.get(id) === waiters) this.settlers.delete(id);
        resolve(this.jobs.get(id) ?? job);
      };
      const timer = setTimeout(done, ms);
      waiters.add(done);
    });
  }

  /**
   * Draw: Codex conversations draw themselves; Claude conversations through the work's drawing
   * session (or the Codex session the user picked). The card shows in the conversation that asked
   * at once, and in the drawing session after its request. (0.6.2) While the work's drawing session
   * draws, a drawing for it waits its turn (its card says so) instead of being refused.
   */
  async draw(originId: string, request: DrawRequest): Promise<DrawResult> {
    const origin = this.host.session(originId);
    if (!origin) throw new HttpError(404, "session_not_found", "세션을 찾지 못했습니다.");
    const id = request.requestId.trim();
    const brief = request.brief.trim();
    if (!id) throw new HttpError(400, "missing_request_id", "requestId가 필요합니다.");
    if (!brief) throw new HttpError(400, "empty_brief", "무엇을 그릴지 적어 주세요.");
    if (brief.length > 4000) throw new HttpError(413, "brief_too_long", "그릴 내용이 너무 깁니다(4000자까지).");
    const existing = this.jobs.get(id);
    if (existing) {
      if (existing.originSessionId !== originId || existing.brief !== brief) throw new HttpError(409, "request_id_conflict", "같은 requestId로 다른 그림을 요청했습니다.");
      return { duplicate: true, image: existing };
    }
    const work = this.host.work(origin.workId, origin.workspaceId);
    if (!work) throw new HttpError(404, "work_not_found", "작업을 찾지 못했습니다.");
    const { templates, rules } = this.templates();
    const template = request.templateId ? templates.find((entry) => entry.id === request.templateId) : null;
    if (request.templateId && !template) throw new HttpError(404, "template_not_found", "그림 템플릿을 찾지 못했습니다.");
    const aspect = isImageAspect(request.aspect) ? request.aspect : "auto";
    const transparent = Boolean(request.transparent);
    const via = request.via ?? null;
    // (0.6.3 G3) Who draws: the switch's engine for this one picture, the engine of a session picked by hand, or the
    // setting (설정 › 그림을 그릴 엔진). Asked, or the set engine cannot draw now: the card asks the person first.
    const engines = this.host.drawEngines();
    let engine: DrawEngine | null = null;
    let pick: ImageInfo["pick"] | undefined;
    if (request.engine === "gemini" || request.engine === "codex") {
      if (!engines.able[request.engine]) throw new HttpError(409, "draw_engine_unavailable", engines.why[request.engine] ?? `지금은 ${DRAW_ENGINE_LABEL[request.engine]}로 그릴 수 없습니다.`);
      engine = request.engine;
    } else if (via && via !== "helper" && via !== "new") {
      engine = this.host.session(via)?.provider === "gemini" ? "gemini" : "codex";
    } else {
      const resolved = resolveFor(engines, origin);
      if ("engine" in resolved) engine = resolved.engine;
      else if ("ask" in resolved) pick = { why: "ask", engines: resolved.ask };
      else if ("unavailable" in resolved) {
        // The set engine cannot draw now and neither can the other: refused with why (a card could offer nothing).
        if (!resolved.other) throw new HttpError(409, "draw_engine_unavailable", engines.why[resolved.unavailable] ?? `지금은 ${DRAW_ENGINE_LABEL[resolved.unavailable]}로 그릴 수 없습니다.`);
        pick = { why: "unavailable", engines: [resolved.other], wanted: resolved.unavailable, detail: engines.why[resolved.unavailable] ?? null };
      }
      else throw new HttpError(409, "no_draw_engine", "그림을 그릴 수 있는 엔진이 없습니다. 설정 › AI 엔진에서 Codex나 Gemini를 설치하고 로그인해 주세요.");
    }
    const prompt = assembleImagePrompt({ brief, template, rules, aspect });
    const info: ImageInfo = {
      id,
      workId: work.id,
      workspaceId: origin.workspaceId,
      originSessionId: origin.id,
      drawSessionId: origin.id,
      status: "drawing",
      brief,
      template: template?.name ?? null,
      templateId: template?.id ?? null,
      aspect,
      transparent,
      prompt,
      revisedPrompt: null,
      path: null,
      relPath: null,
      width: null,
      height: null,
      bytes: null,
      insertInto: request.insertInto ?? null,
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
      ...(request.by === "engine" ? { by: "engine" as const } : {}),
      ...(pick ? { pick } : {}),
    };
    if (pick) {
      // Not sent anywhere yet: the card in the conversation that asked waits for the person's pick.
      this.save(info);
      this.host.upsertItem(origin.id, this.item(info));
      return { duplicate: false, image: info };
    }
    await this.dispatch(info, origin, work, via, engine!);
    return { duplicate: false, image: this.jobs.get(id)! };
  }

  /**
   * (0.6.3 G3) The engine picked on a card that asked: the drawing goes to it now. An "ask" pick is kept as that
   * conversation engine's value (설정 › 그림을 그릴 엔진); an "unavailable" pick is for this picture only.
   */
  async pickEngine(id: string, engine: DrawEngine): Promise<ImageInfo> {
    const job = this.get(id);
    if (!job.pick || job.status !== "drawing") throw new HttpError(409, "not_picking", "엔진을 고를 그림이 아닙니다.");
    if (!job.pick.engines.includes(engine)) throw new HttpError(400, "invalid_engine", "이 그림에서는 고를 수 없는 엔진입니다.");
    const engines = this.host.drawEngines();
    if (!engines.able[engine]) throw new HttpError(409, "draw_engine_unavailable", engines.why[engine] ?? `지금은 ${DRAW_ENGINE_LABEL[engine]}로 그릴 수 없습니다.`);
    const origin = this.host.session(job.originSessionId);
    const work = origin ? this.host.work(origin.workId, origin.workspaceId) : undefined;
    if (!origin || !work) throw new HttpError(404, "session_not_found", "그림을 요청한 대화를 찾지 못했습니다.");
    const next: ImageInfo = { ...job };
    delete next.pick;
    this.save(next);
    try {
      await this.dispatch(next, origin, work, job.by === "engine" ? "helper" : null, engine);
    } catch (error) {
      // Not sent (its conversation is busy, …): the card keeps asking, as before the click.
      if (this.jobs.get(id)?.status === "drawing") {
        this.save(job);
        this.host.upsertItem(origin.id, this.item(job));
      }
      throw error;
    }
    if (job.pick.why === "ask") this.host.rememberEngine(origin.provider, engine);
    return this.jobs.get(id)!;
  }

  /** Send a drawing to the session that draws it: at once, or after the drawings already waiting for it (0.6.2). */
  private async dispatch(info: ImageInfo, origin: Session, work: Work, via: string | null, engine: DrawEngine) {
    const { session: drawer, shared } = this.drawerFor(origin, work, via, engine);
    // (0.6.2) The work's drawing session is drawing (or drawings wait for it already): this one waits its turn.
    const line = this.waiting.get(drawer.id) ?? [];
    const wait = shared && (!free(drawer) || this.turns.has(drawer.id) || line.length > 0);
    if (wait && line.length >= this.queueLimit) {
      this.finish(info.id, { status: "failed", error: `앞선 그림 뒤에 ${line.length}장이 이미 기다립니다. 그 그림들이 끝난 뒤에 다시 그려 주세요.` });
      throw new HttpError(409, "draw_queue_full", `앞선 그림 뒤에 ${line.length}장이 이미 기다립니다. 그 그림들이 끝난 뒤에 다시 그려 주세요.`);
    }
    const sent: ImageInfo = { ...info, drawSessionId: drawer.id, ...(engine === "gemini" ? { engine: "gemini" as const } : {}), ...(wait ? { queued: true } : {}) };
    this.save(sent);
    if (wait) {
      // Shown at once where it was asked; the drawing session shows it when its turn comes.
      this.host.upsertItem(origin.id, this.item(sent));
      this.waiting.set(drawer.id, [...line, info.id]);
      this.watchLine();
      return;
    }
    await this.start(info.id);
  }

  /**
   * Send a drawing to its drawing session: at once, or when its turn in the line came. Throws when it could not be
   * sent (its card says why).
   */
  private async start(id: string) {
    let job = this.jobs.get(id)!;
    const drawerId = job.drawSessionId;
    // Before anything is awaited: from now on the session counts as drawing this one.
    this.turns.set(drawerId, id);
    if (job.queued) {
      job = { ...job };
      delete job.queued;
      this.save(job);
    }
    const origin = this.host.session(job.originSessionId);
    if (drawerId !== job.originSessionId && origin) this.host.upsertItem(origin.id, this.item(job));
    const work = this.host.work(job.workId, job.workspaceId);
    const from = drawerId !== job.originSessionId && origin ? { sessionId: origin.id, label: `${work?.title ?? ""} · ${origin.purpose} (${PROVIDER_LABEL[origin.provider]})` } : null;
    try {
      // (0.6.3 G3) Gemini (agy) gets the picture in words; Codex its image tool's instruction.
      const engineText = this.host.session(drawerId)?.provider === "gemini" ? geminiDrawingInstruction({ prompt: job.prompt, transparent: job.transparent }) : drawingInstruction({ prompt: job.prompt, transparent: job.transparent });
      const sent = await this.host.send(drawerId, id, job.brief, from, { engineText, draw: { template: job.template, aspect: job.aspect, ...(job.by ? { by: job.by } : {}) } });
      if (sent.duplicate) throw new HttpError(409, "request_id_conflict", "같은 요청을 이미 보냈습니다.");
    } catch (error) {
      if (this.turns.get(drawerId) === id) this.turns.delete(drawerId);
      this.finish(id, { status: "failed", error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
    const after = this.host.session(drawerId);
    if (after?.status === "error" && this.jobs.get(id)?.status === "drawing") {
      if (this.turns.get(drawerId) === id) this.turns.delete(drawerId);
      this.finish(id, { status: "failed", error: `${PROVIDER_LABEL[after.provider]}에 보내지 못했습니다${after.lastError ? `: ${after.lastError}` : "."}` });
    } else {
      // The picture may already be in (a quick engine): show what the drawing is now.
      this.publish(this.jobs.get(id)!);
    }
  }

  /**
   * (0.6.2) The line of a drawing session: drawings that can no longer be drawn fail with why, and the oldest goes once
   * the session is free (no turn running, none of the drawings on its way).
   */
  private pump(drawerId: string) {
    const line = this.waiting.get(drawerId);
    if (!line) return;
    const drawer = this.host.session(drawerId);
    const now = Date.now();
    const kept: string[] = [];
    for (const id of line) {
      const job = this.jobs.get(id);
      if (!job || job.status !== "drawing") continue;
      const why = !drawer || drawer.archivedAt ? `그림을 그릴 ${drawer ? PROVIDER_LABEL[drawer.provider] : ""} 대화가 없어져 그리지 못했습니다. 다시 그려 주세요.`.replace("그릴  대화", "그릴 대화") : now - job.createdAt > this.queueWaitMs ? "앞선 그림이 오래 끝나지 않아 그리지 않았습니다. 다시 그려 주세요." : null;
      if (why) this.finish(id, { status: "failed", error: why });
      else kept.push(id);
    }
    const next = drawer && !drawer.archivedAt && free(drawer) && !this.turns.has(drawerId) ? kept.shift() : undefined;
    if (kept.length) this.waiting.set(drawerId, kept);
    else this.waiting.delete(drawerId);
    this.watchLine();
    // One that could not be sent says why on its card.
    if (next) void this.start(next).catch(() => undefined);
  }

  /** (0.6.2) While drawings wait, their lines are also looked at now and then (a turn's end looks at once). */
  private watchLine() {
    if (this.waiting.size && !this.waitTimer) {
      this.waitTimer = setInterval(() => {
        for (const drawerId of [...this.waiting.keys()]) this.pump(drawerId);
      }, this.queueTickMs);
      this.waitTimer.unref();
    } else if (!this.waiting.size && this.waitTimer) {
      clearInterval(this.waitTimer);
      this.waitTimer = null;
    }
  }

  /**
   * Who draws, and whether it is the work's drawing session (which takes drawings in turn, 0.6.2). (0.6.3 G3) The engine
   * is decided before: a conversation of that engine draws itself; any other conversation goes through the work's
   * drawing session of that engine (a Codex one, or a Gemini one).
   */
  private drawerFor(origin: Session, work: Work, via: string | null, engine: DrawEngine = "codex"): { session: Session; shared: boolean } {
    const label = PROVIDER_LABEL[engine];
    const mine = this.host.sessions().filter((session) => session.workId === work.id && session.workspaceId === origin.workspaceId && session.provider === engine && !session.archivedAt);
    if (via === "new") return { session: this.newHelper(work, origin.workspaceId, engine), shared: true };
    if (via === "helper") return { session: this.helperOf(work, mine, origin.workspaceId, engine), shared: true };
    if (via) {
      const chosen = mine.find((session) => session.id === via);
      if (!chosen) throw new HttpError(404, "draw_session_not_found", `그릴 ${label} 세션을 찾지 못했습니다.`);
      if (this.isHelper(chosen)) return { session: chosen, shared: true };
      if (!free(chosen)) throw new HttpError(409, "session_busy", `「${chosen.purpose}」 ${label} 세션이 일하는 중입니다. 끝난 뒤에 그리거나 다른 세션을 고르세요.`);
      return { session: chosen, shared: false };
    }
    if (origin.provider === engine) {
      if (this.isHelper(origin)) return { session: origin, shared: true };
      if (!free(origin)) throw new HttpError(409, "session_busy", `${label}가 일하는 중입니다. 끝난 뒤에 그리거나, 그림 메뉴에서 다른 ${label} 세션을 고르세요.`);
      return { session: origin, shared: false };
    }
    // Claude cannot draw, and a conversation of the other engine does not: the work's drawing session of this engine does.
    return { session: this.helperOf(work, mine, origin.workspaceId, engine), shared: true };
  }

  /** The work's drawing session of an engine (made on first use). Busy, it still is the one: the drawing waits for it (0.6.2). */
  private helperOf(work: Work, sessions: Session[], workspaceId: string | undefined, engine: DrawEngine) {
    const helpers = engine === "gemini" ? this.geminiHelpers : this.helpers;
    const helper = sessions.find((session) => session.id === helpers.get(workspaceId ?? work.id)) ?? sessions.findLast((session) => session.purpose === HELPER_PURPOSE);
    return helper ?? this.newHelper(work, workspaceId, engine);
  }

  /** A work's drawing session ("그림"): it takes drawings one after another. */
  private isHelper(session: Session) {
    return session.purpose === HELPER_PURPOSE || [...this.helpers.values(), ...this.geminiHelpers.values()].includes(session.id);
  }

  private newHelper(work: Work, workspaceId: string | undefined, engine: DrawEngine = "codex") {
    const session = this.host.createSession(work.id, { provider: engine, purpose: HELPER_PURPOSE, workspaceId });
    (engine === "gemini" ? this.geminiHelpers : this.helpers).set(workspaceId ?? work.id, session.id);
    this.persist();
    return session;
  }

  /** (0.6.3) The pictures of a session's running turn (made on first use, dropped when the turn ends). */
  private turnOf(sessionId: string): TurnPictures {
    let turn = this.turnPictures.get(sessionId);
    if (!turn) this.turnPictures.set(sessionId, (turn = { cards: 0, bundle: null, hashes: new Set() }));
    return turn;
  }

  /** (0.6.3) A card for a picture its engine drew without a drawing Workbench asked for. */
  private engineCard(session: Session, work: Work, id: string, brief: string, prompt: string, job?: ImageInfo): ImageInfo {
    return {
      id,
      workId: work.id,
      workspaceId: session.workspaceId,
      originSessionId: job?.originSessionId ?? session.id,
      drawSessionId: session.id,
      status: "drawing",
      brief: job?.brief ?? brief,
      template: job?.template ?? null,
      aspect: job?.aspect ?? "auto",
      transparent: job?.transparent ?? false,
      prompt: job?.prompt ?? prompt,
      revisedPrompt: null,
      path: null,
      relPath: null,
      width: null,
      height: null,
      bytes: null,
      insertInto: null,
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
      ...(job?.by ? { by: job.by } : {}),
      ...(session.provider === "gemini" ? { engine: "gemini" as const } : {}),
    };
  }

  /**
   * (0.6.3) The engine started drawing on its own (agy's image subagent, G2): a card in the conversation says so at
   * once, and the next picture of the turn fills it. A drawing Workbench sent (its card shows already) makes none; after
   * the turn's fourth card one bundle card stands for the rest.
   */
  onEngineDrawing(sessionId: string, drawing: { key: string; brief: string | null }) {
    const session = this.host.session(sessionId);
    const work = session ? this.host.work(session.workId, session.workspaceId) : undefined;
    if (!session || !work || this.turns.has(sessionId)) return;
    const id = `${session.provider}:${sessionId}:${drawing.key}`;
    if (this.jobs.has(id)) return;
    const turn = this.turnOf(sessionId);
    if (turn.cards >= MAX_TURN_CARDS && turn.bundle) return;
    const label = PROVIDER_LABEL[session.provider];
    const info = this.engineCard(session, work, id, drawing.brief ?? `${label}가 그리는 그림`, drawing.brief ?? "");
    this.save(info);
    if (turn.cards >= MAX_TURN_CARDS) turn.bundle = id;
    else {
      turn.cards += 1;
      this.open.set(sessionId, [...(this.open.get(sessionId) ?? []), id]);
    }
    this.publish(info);
  }

  /** (0.6.3) The turn ended: its engine's drawings (by their keys) that got no picture say why; drawn ones stay. */
  onEngineDrawingsEnd(sessionId: string, keys: string[], reason: string) {
    const session = this.host.session(sessionId);
    if (!session) return;
    for (const key of keys) {
      const id = `${session.provider}:${sessionId}:${key}`;
      if (this.jobs.get(id)?.status === "drawing") this.finish(id, { status: "failed", error: reason });
    }
    const open = (this.open.get(sessionId) ?? []).filter((id) => this.jobs.get(id)?.status === "drawing");
    if (open.length) this.open.set(sessionId, open);
    else this.open.delete(sessionId);
    // A drawing Workbench sent to this conversation that just failed for want of a picture: the quota is why.
    if (reason.startsWith("Gemini 사용 한도")) {
      const recent = [...this.jobs.values()].filter((job) => job.drawSessionId === sessionId && job.status === "failed" && job.finishedAt !== null && Date.now() - job.finishedAt < 120_000
        && /그림 없이 답을 마쳤습니다|응답이 끝나지 못해 그림을 받지 못했습니다/.test(job.error ?? ""));
      for (const job of recent) this.finish(job.id, { status: "failed", error: reason });
    }
  }

  /** (0.6.3) The oldest card of the session's engine still waiting for its picture. */
  private takeOpen(sessionId: string): ImageInfo | null {
    const open = (this.open.get(sessionId) ?? []).filter((id) => this.jobs.get(id)?.status === "drawing");
    const next = open.shift();
    if (open.length) this.open.set(sessionId, open);
    else this.open.delete(sessionId);
    return next ? this.jobs.get(next)! : null;
  }

  /**
   * (0.6.3) The picture's file in `images/`: one with exactly these bytes that is there already (agy's own copy, the
   * same picture again), else a new file that never overwrites.
   */
  private keep(work: Work, brief: string, bytes: { data: Buffer; kind: ImageKind }, hash: string): ImageMore {
    const folder = join(work.cwd, "images");
    mkdirSync(folder, { recursive: true });
    let path = sameFile(folder, bytes.data, hash);
    if (!path) {
      path = reserveImagePath(work.cwd, brief, Date.now(), bytes.kind);
      writeFileSync(path, bytes.data, { flag: "wx" });
    }
    const size = imageSize(bytes.data, bytes.kind);
    return { path, relPath: relative(work.cwd, path), width: size?.width ?? null, height: size?.height ?? null, bytes: bytes.data.length };
  }

  /**
   * An engine finished a picture (Codex's image tool, or agy's subagent as the Gemini adapter finds its file): copy it
   * into the work folder and show it — in the drawing it was asked for, in a card the engine's drawing opened, or in a
   * card of its own (after the turn's fourth, in the turn's one bundle card). The same picture twice in a turn is one.
   */
  onEngineImage(sessionId: string, image: EngineImage) {
    const session = this.host.session(sessionId);
    const work = session ? this.host.work(session.workId, session.workspaceId) : undefined;
    if (!session || !work || this.handled.has(image.id)) return;
    this.handled.add(image.id);
    const label = PROVIDER_LABEL[session.provider];
    const failed = Boolean(image.failure) || image.status === "failed";
    const bytes = failed ? null : engineImageBytes(image);
    const hash = bytes ? sha256(bytes.data) : null;
    const turn = this.turnOf(sessionId);
    if (hash && turn.hashes.has(hash)) return;
    const jobId = this.turns.get(sessionId);
    const job = jobId ? this.jobs.get(jobId) : undefined;
    let info = job?.status === "drawing" ? job : null;
    // A picture that cannot be read (a link to nothing) neither takes a drawing card nor makes a card of its own.
    if (!job && session.provider === "gemini" && !failed && !bytes) return;
    if (!info && !failed && bytes) info = this.takeOpen(sessionId);
    let bundle = false;
    if (!info && turn.cards >= MAX_TURN_CARDS) {
      const current = turn.bundle ? this.jobs.get(turn.bundle) : undefined;
      if (current?.status === "done" && bytes && hash) {
        try {
          const more = this.keep(work, current.brief, bytes, hash);
          turn.hashes.add(hash);
          this.save({ ...current, more: [...(current.more ?? []), more] });
          this.publish(this.jobs.get(current.id)!);
        } catch {
          // Not saved: the bundle card stays as it is (the picture is still agy's or Codex's own).
        }
        return;
      }
      if (current?.status === "drawing") info = current;
      else bundle = true;
    }
    if (!info) {
      // A further picture of the turn, or one the engine drew on its own when asked in words.
      const id = session.provider === "codex" ? `codex:${image.id}` : `${session.provider}:${image.id}`;
      info = this.engineCard(session, work, id, firstLine(image.revisedPrompt) || firstLine(image.brief ?? null) || `${label}가 그린 그림`, image.revisedPrompt ?? "", job);
      this.save(info);
      // (0.6.2) A further picture of a drawing's turn: whoever waits for that drawing hears of it too (workbench-draw).
      if (job && jobId) this.extras.set(jobId, [...(this.extras.get(jobId) ?? []), info.id]);
      if (bundle) turn.bundle = info.id;
      else turn.cards += 1;
    }
    if (failed) {
      this.finish(info.id, { status: "failed", error: failureText(image.failure, label), revisedPrompt: image.revisedPrompt });
      return;
    }
    if (!bytes || !hash) {
      this.finish(info.id, { status: "failed", error: `${label}가 보낸 그림 파일을 받지 못했습니다.`, revisedPrompt: image.revisedPrompt });
      return;
    }
    try {
      const kept = this.keep(work, info.brief, bytes, hash);
      turn.hashes.add(hash);
      this.finish(info.id, { status: "done", ...kept, revisedPrompt: image.revisedPrompt, error: null });
    } catch (error) {
      this.finish(info.id, { status: "failed", error: `그림을 작업 폴더에 저장하지 못했습니다: ${error instanceof Error ? error.message : String(error)}` });
    }
  }

  /**
   * The drawing turn ended: without a picture the card says why. A drawing session's reply is
   * the picture, already shown in the conversation that asked, so it is not another "새 답".
   */
  afterTurn(sessionId: string, status: "completed" | "interrupted" | "failed") {
    const jobId = this.turns.get(sessionId);
    this.turns.delete(sessionId);
    // (0.6.3) The next turn counts its own cards and never fills this turn's drawing cards (those still open are ended by
    // the adapter, by their keys).
    this.turnPictures.delete(sessionId);
    this.open.delete(sessionId);
    const job = jobId ? this.jobs.get(jobId) : undefined;
    if (job && job.originSessionId !== sessionId) this.host.markSeen(sessionId);
    // (0.6.2) The next drawing waiting for this session goes as soon as the session is free again.
    if (this.waiting.has(sessionId)) setTimeout(() => this.pump(sessionId), 0).unref();
    if (!job || job.status !== "drawing") return;
    const drawer = this.host.session(sessionId);
    const label = drawer ? PROVIDER_LABEL[drawer.provider] : "Codex";
    this.finish(job.id, {
      status: "failed",
      error:
        status === "interrupted"
          ? "멈춰서 그림을 그리지 않았습니다."
          : status === "failed"
            ? "응답이 끝나지 못해 그림을 받지 못했습니다."
            : `${label}가 그림 없이 답을 마쳤습니다. ${label}의 답을 확인해 주세요.`,
    });
  }

  /**
   * (0.6.3 G4) A layer the person exported from Flow, brought onto a drawn picture's card: kept beside the picture in
   * `images/<picture>-layers/` (never overwriting), a raster picture or an SVG (listed by name: SVG is never served).
   */
  importLayer(imageId: string, rawName: string, data: Buffer): ImageInfo {
    const job = this.get(imageId);
    if (job.status !== "done" || !job.path) throw new HttpError(409, "not_drawn", "다 그린 그림에만 레이어를 가져올 수 있습니다.");
    const work = this.host.work(job.workId, job.workspaceId);
    if (!work) throw new HttpError(404, "work_not_found", "작업을 찾지 못했습니다.");
    if ((job.layers?.length ?? 0) >= MAX_LAYERS) throw new HttpError(409, "too_many_layers", `한 그림에는 레이어를 ${MAX_LAYERS}장까지 가져올 수 있습니다.`);
    if (!data.length || data.length > MAX_IMAGE_BYTES) throw new HttpError(413, "layer_too_large", "레이어 파일이 비었거나 너무 큽니다(60MB까지).");
    const raster = sniffImage(data);
    const head = raster ? "" : data.subarray(0, 4096).toString("utf8");
    const svg = !raster && /^\uFEFF?\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head);
    if (!raster && !svg) throw new HttpError(415, "not_image", "그림 파일(png·jpg·webp·gif)이나 SVG만 레이어로 가져올 수 있습니다.");
    const extension = raster ?? "svg";
    const stem = (basename(rawName).replace(/\.[^.]*$/, "").normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || "layer").slice(0, 60);
    const folder = join(work.cwd, dirnameOf(job.path, work.cwd), `${basename(job.path).replace(/\.[^.]*$/, "")}-layers`);
    mkdirSync(folder, { recursive: true });
    let path = join(folder, `${stem}.${extension}`);
    for (let index = 2; existsSync(path); index += 1) {
      if (index > 999) throw new HttpError(409, "name_taken", "같은 이름의 레이어가 너무 많습니다.");
      path = join(folder, `${stem}-${index}.${extension}`);
    }
    writeFileSync(path, data, { flag: "wx" });
    const size = raster ? imageSize(data, raster) : null;
    const layer: ImageLayer = { path, relPath: relative(work.cwd, path), name: basename(path), kind: raster ? "raster" : "svg", width: size?.width ?? null, height: size?.height ?? null };
    const next: ImageInfo = { ...job, layers: [...(job.layers ?? []), layer] };
    this.save(next);
    this.publish(next);
    return next;
  }

  /** A picture file inside a work folder (only raster images, never outside the folder). */
  file(workId: string, raw: string, workspaceId?: string) {
    const work = this.host.work(workId, workspaceId);
    if (!work) throw new HttpError(404, "work_not_found", "작업을 찾지 못했습니다.");
    if (!raw.trim()) throw new HttpError(400, "missing_path", "그림 경로가 필요합니다.");
    const path = isAbsolute(raw) ? raw : resolve(work.cwd, raw);
    const kind = EXTENSIONS[extname(path).toLowerCase()];
    if (!kind) throw new HttpError(415, "not_image", "그림 파일(png·jpg·webp·gif)만 열 수 있습니다.");
    let real: string;
    let root: string;
    try {
      real = realpathSync(path);
      root = realpathSync(work.cwd);
    } catch {
      throw new HttpError(404, "file_missing", "그림 파일이 없습니다.");
    }
    if (real !== root && !real.startsWith(root + sep)) throw new HttpError(403, "outside", "작업 폴더 밖의 파일은 열 수 없습니다.");
    if (!statSync(real).isFile()) throw new HttpError(404, "file_missing", "그림 파일이 없습니다.");
    return { path: real, type: IMAGE_MIME[kind] };
  }

  private item(info: ImageInfo): TranscriptItem {
    return { kind: "image", id: `image:${info.id}`, image: info, at: info.createdAt };
  }

  /** The card in the drawing session and, when another conversation asked, there too. */
  private publish(info: ImageInfo) {
    for (const sessionId of new Set([info.drawSessionId, info.originSessionId])) {
      if (this.host.session(sessionId)) this.host.upsertItem(sessionId, this.item(info));
    }
  }

  private finish(id: string, patch: Partial<ImageInfo>) {
    const job = this.jobs.get(id);
    if (!job) return;
    const next: ImageInfo = { ...job, ...patch, finishedAt: Date.now() };
    delete next.queued;
    this.save(next);
    // (0.6.2) A drawing that never left the line has no card in the drawing session.
    if (job.queued) {
      if (this.host.session(next.originSessionId)) this.host.upsertItem(next.originSessionId, this.item(next));
    } else this.publish(next);
    // Whoever waits for it hears now (workbench-draw).
    if (next.status !== "drawing") for (const done of [...(this.settlers.get(id) ?? [])]) done();
  }

  private save(info: ImageInfo) {
    this.jobs.set(info.id, info);
    this.persist();
  }

  private persist() {
    if (this.jobs.size > MAX_JOBS) {
      const keep = [...this.jobs.values()].sort((a, b) => a.createdAt - b.createdAt).slice(-MAX_JOBS);
      this.jobs.clear();
      for (const job of keep) this.jobs.set(job.id, job);
      for (const id of [...this.extras.keys()]) if (!this.jobs.has(id)) this.extras.delete(id);
    }
    this.host.setMeta(JOBS_KEY, JSON.stringify({ jobs: [...this.jobs.values()], helpers: Object.fromEntries(this.helpers), geminiHelpers: Object.fromEntries(this.geminiHelpers) }));
  }
}
