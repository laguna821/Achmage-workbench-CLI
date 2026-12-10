import { randomBytes } from "node:crypto";
import { ASPECT_LABEL, DRAW_ENGINE_LABEL, IMAGE_ASPECTS, aspectFromWord, type DrawEngine, type ImageAspect, type ImageInfo, type ImageTemplate, type ProviderStatus, type Session } from "@workbench/contracts";
import { codexDrawUnavailable, drawerOf, resolveFor, type DrawEngines } from "./draw-engines.ts";
import type { BrowserEngineHooks } from "./browse.ts";
import { toolLineWords } from "./bots/policy-command.ts";
import type { ToolAnswer } from "./bots/service.ts";
import { ConversationTool, type BotCommand, type BotToolOptions, type ConversationToolSpec } from "./bots/tool.ts";
import type { ImageGen } from "./imagegen.ts";
import { shownArg } from "./spool-folders.ts";

// `workbench-draw` (0.6.2 B3, ux/briefs/062-draw.md): "그림을 말로". A Claude or Gemini conversation asked for a picture in
// words draws it on its own: the engine writes what to draw (and, if it likes, a template, a shape, a transparent
// background), the work's Codex drawing session draws it with GPT Image — the composer's 그림 switch's path (imagegen.ts,
// the helper of `drawerFor`) — and the picture shows as the usual card in the conversation that asked, while the engine
// is answered with the saved file's path. A Codex conversation draws with its own image tool: it is only told, in one
// line, where its pictures go.
//
// Transport: the conversation tools' (bots/tool.ts `ConversationTool`, as workbench-bot and workbench-team): a command on
// every engine's PATH that writes its request into its conversation's spool folder with a key of the conversation's own,
// and its MCP form (`workbench-draw mcp`) for Gemini, which takes Workbench's tools as ACP mcpServers. A picture takes a
// while: one call waits up to DRAW_WAIT_MS (Claude Code stops a command after two minutes) and otherwise answers with
// the drawing's id, which `wait <id>` waits for again.
// Only while drawing can work (Codex installed and not saying it cannot draw) is an engine told of the tool — Claude by
// one line of its instructions, Gemini by the MCP server's tool description (its own instructions stay two lines);
// called anyway, the tool says why not.

/** How long one call waits for its picture, and the command's own limit (both under Claude Code's two minutes). */
export const DRAW_WAIT_MS = 90_000;
const COMMAND_WAIT_MS = 100_000;

export const DRAW_USAGE = `workbench-draw "그릴 내용" [--template 이름|id] [--aspect 자동|가로|세로|정사각] [--transparent]
workbench-draw wait <그림 id>
workbench-draw templates
설정에서 정한 엔진(Gemini 또는 Codex)이 그려 작업 폴더 images/에 저장하고 이 대화에 그림 카드로 보여 줍니다. 답에 파일 경로가 옵니다(${DRAW_WAIT_MS / 1000}초 안에 다 못 그리면 그림 id가 오니 wait로 기다리세요).`;

/**
 * What a Claude conversation is told while drawing can work: one line (the tool's answers say the rest). (0.6.3) It names
 * the engine that draws (설정 › 그림을 그릴 엔진), or neither while the person is still to pick one.
 */
export function drawInstructionsFor(engine: DrawEngine | null): string {
  const who = engine ? `${DRAW_ENGINE_LABEL[engine]}가` : "설정에서 정한 엔진(Gemini 또는 Codex)이";
  const topic = engine === "gemini" ? "Gemini는" : engine === "codex" ? "Codex는" : "그리는 엔진은";
  return `그림(삽화·개념도·인포그래픽·아이콘 등)을 그려 달라는 요청이면 workbench-draw "그릴 내용" [--template 개념도] [--aspect 가로|세로|정사각] [--transparent] 를 실행하세요. ${who} 그려 작업 폴더 images/에 저장하고 이 대화에 그림 카드로 보여 줍니다. ${topic} 이 대화를 모르니 무엇을 어떻게 그릴지 구체적으로 한 줄로 쓰세요.`;
}

export const DRAW_INSTRUCTIONS = drawInstructionsFor("codex");

/** (0.6.3 G3) What a Codex conversation whose pictures Gemini draws is told instead of its image-tool line: one line. */
export const CODEX_DRAW_VIA_TOOL = `그림(삽화·개념도·인포그래픽·아이콘 등)은 내장 image_gen 도구 대신 workbench-draw "그릴 내용" [--template 개념도] [--aspect 가로|세로|정사각] [--transparent] 로 그리세요(이 작업대의 설정에서 그림은 Gemini가 그립니다). Gemini는 이 대화를 모르니 무엇을 어떻게 그릴지 구체적으로 한 줄로 쓰세요.`;

/** What a Codex conversation is told (it draws with its own image tool): one line. */
export const CODEX_DRAW_LINE = "그림을 그리면(image_gen) Workbench가 작업 폴더 images/에 저장하고 이 대화에 그림 카드로 보여 주므로, 파일을 따로 옮기거나 복사하지 않아도 됩니다.";

const NOT_HERE = "이 대화에서는 쓸 수 없습니다(이 대화의 엔진이 직접 그립니다. Codex는 내장 image_gen 도구로, Gemini는 agy의 그림 기능으로 그립니다).";

/** Why Codex cannot draw on this computer now, or null (as far as Codex has said: not knowing counts as able). */
export const drawUnavailable = codexDrawUnavailable;

/** (0.6.3 G3) Nobody can draw a conversation's pictures: said by the tool, and the reason no line is given. */
export const NO_DRAW_ENGINE = "그림을 그릴 수 있는 엔진이 없습니다. 설정 › AI 엔진에서 Codex나 Gemini를 설치하고 로그인해 주세요(Gemini는 사용을 켜야 합니다).";

/** (0.6.3) Who draws a conversation's pictures when no setting is given (0.6.2's way): Gemini itself; Codex itself and for Claude. */
export const ownDrawer = (session: Session): DrawEngine | null => (session.provider === "gemini" ? "gemini" : "codex");

/**
 * The conversations that draw with the tool, not archived, not an ask (read only) or a 원탁 seat (sealed): Claude (it has
 * no image model), and (0.6.3) a Codex or Gemini conversation whose pictures another engine draws (설정 › 그림을 그릴 엔진).
 * A Gemini conversation that draws itself does not get it: agy's own image subagent draws (G1).
 */
export const drawEligible = (session: Session, drawer: (session: Session) => DrawEngine | null = ownDrawer) => {
  if (session.archivedAt || session.ask || session.expert?.tableId) return false;
  if (session.provider === "claude") return true;
  const engine = drawer(session);
  return engine !== null && engine !== session.provider;
};

/**
 * A plain `workbench-draw …` line (no shell syntax: words, or quoted text without `$`, backquotes or backslashes in double
 * quotes; the grant path's character rule, policy-command.ts `toolLineWords`): a drawing, `wait <id>` or `templates`. The
 * gateway lets it run without a card in a conversation that may use the tool. (Never `mcp`: that one reads its input.)
 */
export function isPlainDrawCommand(line: string, platform: NodeJS.Platform = process.platform): boolean {
  const words = toolLineWords(line, platform);
  if (!words || words[0] !== "workbench-draw" || words.length < 2) return false;
  if (words[1] === "mcp") return false;
  if (words[1] === "wait") return words.length === 3 || (words.length === 4 && words[3] === "--mcp");
  if (words[1] === "templates") return words.length === 2;
  return true;
}

export type DrawArgs = { brief: string; template: string | null; aspect: ImageAspect; transparent: boolean; mcp: boolean };

/** A drawing's arguments: the words are what to draw; `--template`, `--aspect` (an id or a Korean word), `--transparent`. */
export function parseDrawArgs(args: readonly string[]): DrawArgs | string {
  const words: string[] = [];
  let template: string | null = null, aspect: ImageAspect = "auto", transparent = false, mcp = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const flag = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(arg);
    if (!flag) { words.push(arg); continue; }
    const [, name, inline] = flag;
    if ((name === "transparent" || name === "mcp") && inline === undefined) {
      if (name === "transparent") transparent = true;
      else mcp = true;
      continue;
    }
    if (name !== "template" && name !== "aspect") return `알 수 없는 인자입니다: ${shownArg(arg)}\n${DRAW_USAGE}`;
    const value = inline ?? args[(index += 1)];
    if (value === undefined || !value.trim()) return `--${name} 뒤에 값이 필요합니다.`;
    if (name === "template") template = value.trim();
    else {
      const found = aspectFromWord(value);
      if (!found) return `비율은 ${IMAGE_ASPECTS.map((entry) => ASPECT_LABEL[entry]).join("·")} 중 하나입니다(받은 값: ${shownArg(value)}).`;
      aspect = found;
    }
  }
  const brief = words.join(" ").trim();
  if (!brief) return `무엇을 그릴지 적어 주세요.\n${DRAW_USAGE}`;
  return { brief, template, aspect, transparent, mcp };
}

/** A template by its id, or by its name with spaces and case set aside ("개념도", "CMDS 일러스트"). */
function findTemplate(templates: readonly ImageTemplate[], word: string): ImageTemplate | null {
  const plain = (text: string) => text.replace(/\s+/g, "").toLowerCase();
  return templates.find((template) => template.id === word) ?? templates.find((template) => plain(template.name) === plain(word)) ?? null;
}

const fail = (message: string): ToolAnswer => ({ code: 1, stdout: "", stderr: `workbench-draw: ${message}\n` });

/** What the engine is told about a drawing: its file(s), why it failed, or that it is still drawing (and how to wait). */
export function drawAnswer(info: ImageInfo, pictures: readonly ImageInfo[], mcp: boolean): ToolAnswer {
  if (info.status === "failed") return fail(`그리지 못했습니다: ${info.error ?? "까닭을 알 수 없습니다."}`);
  if (info.status === "drawing" && info.pick) {
    // (0.6.3 G3) The person picks the engine on the card first.
    const again = mcp ? `다시 기다리려면 wait_picture 도구에 id "${info.id}"를 주세요.` : `다시 기다리려면: workbench-draw wait ${info.id}`;
    const why = info.pick.why === "ask"
      ? "어느 엔진(Gemini·Codex)으로 그릴지 사람이 이 대화의 그림 카드에서 고르는 중입니다"
      : `설정한 그림 엔진(${info.pick.wanted ? DRAW_ENGINE_LABEL[info.pick.wanted] : "?"})을 지금 쓸 수 없어, 사람이 다른 엔진으로 그릴지 이 대화의 그림 카드에서 고르는 중입니다`;
    return { code: 0, stdout: `${why}(그림 id ${info.id}).\n${again}\n`, stderr: "" };
  }
  if (info.status === "drawing") {
    const again = mcp ? `다시 기다리려면 wait_picture 도구에 id "${info.id}"를 주세요.` : `다시 기다리려면: workbench-draw wait ${info.id}`;
    const now = info.queued ? "앞선 그림이 끝나기를 기다리는 중입니다" : "아직 그리는 중입니다";
    return { code: 0, stdout: `${now}(그림 id ${info.id}). 다 그리면 이 대화에 그림 카드로 나옵니다.\n${again}\n`, stderr: "" };
  }
  const done = pictures.filter((picture) => picture.status === "done" && picture.path);
  const lines = [
    `그림을 그렸습니다(그림 id ${info.id}).`,
    ...done.map((picture) => `- ${picture.path}${picture.relPath ? ` (작업 폴더의 ${picture.relPath}${picture.width ? `, ${picture.width}×${picture.height}` : ""})` : ""}`),
    "이 대화에 그림 카드로도 보입니다. 문서나 슬라이드에 넣을 때 이 경로를 쓰세요.",
  ];
  return { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

/** What the tool needs of the drawings (imagegen.ts). */
export type DrawImages = Pick<ImageGen, "draw" | "settle" | "pictures" | "get" | "templates" | "drawing">;

/** The commands of `workbench-draw`: a drawing (the default), `wait`, `templates`. */
export function drawCommands(images: DrawImages, options: { unavailable: (sessionId: string) => string | null; waitMs?: number }): Record<string, BotCommand> {
  const waitMs = options.waitMs ?? DRAW_WAIT_MS;
  return {
    draw: {
      usage: DRAW_USAGE, input: false,
      run: async ({ sessionId, args }) => {
        const asked = parseDrawArgs(args);
        if (typeof asked === "string") return fail(asked);
        const unavailable = options.unavailable(sessionId);
        if (unavailable) return fail(unavailable);
        const template = asked.template ? findTemplate(images.templates().templates, asked.template) : null;
        if (asked.template && !template) return fail(`그림 템플릿 「${shownArg(asked.template)}」을(를) 찾지 못했습니다. 목록: workbench-draw templates`);
        const templateId = template?.id ?? null;
        // The same request asked again while it is drawing (an engine that did not wait): that drawing, not a second one.
        const same = images.drawing(sessionId).find((job) => job.brief === asked.brief && (job.templateId ?? null) === templateId && job.aspect === asked.aspect && job.transparent === asked.transparent);
        let image: ImageInfo;
        try {
          image = same ?? (await images.draw(sessionId, { requestId: `draw-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, brief: asked.brief, templateId, aspect: asked.aspect, transparent: asked.transparent, via: "helper", by: "engine" })).image;
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        const settled = await images.settle(image.id, waitMs);
        return drawAnswer(settled, images.pictures(settled.id), asked.mcp);
      },
    },
    wait: {
      usage: "workbench-draw wait <그림 id>", input: false,
      run: async ({ sessionId, args }) => {
        const mcp = args.includes("--mcp");
        const rest = args.filter((arg) => arg !== "--mcp");
        if (rest.length !== 1) return fail("기다릴 그림 id를 하나 주세요. workbench-draw wait <그림 id>");
        let job: ImageInfo | null = null;
        try { job = images.get(rest[0]!); } catch { job = null; }
        // Only what this conversation asked for (another conversation's drawing is not named here).
        if (!job || job.originSessionId !== sessionId) return fail(`이 대화에서 요청한 그림 가운데 id 「${shownArg(rest[0]!)}」가 없습니다.`);
        const settled = await images.settle(job.id, waitMs);
        return drawAnswer(settled, images.pictures(settled.id), mcp);
      },
    },
    templates: {
      usage: "workbench-draw templates", input: false,
      run: ({ args }) => {
        if (args.length) return fail(`알 수 없는 인자입니다.\n${DRAW_USAGE}`);
        const lines = [
          "그림 템플릿(--template 에 이름이나 id):",
          ...images.templates().templates.map((template) => `- ${shownArg(template.name)} (${template.id})${template.builtIn ? "" : " · 내 템플릿"}`),
          `비율(--aspect): ${IMAGE_ASPECTS.map((aspect) => ASPECT_LABEL[aspect]).join(", ")} · 투명 배경: --transparent`,
        ];
        return { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
      },
    },
  };
}

/**
 * The wrapper's own part (after bots/tool.ts WRAPPER_CORE): the command line (a drawing unless it starts with `wait` or
 * `templates`) and the MCP tools, turned into the same arguments (`--mcp`: the answer names the MCP tool to wait with).
 */
const DRAW_TAIL = String.raw`
const TOOLS = [
  { name: "draw_picture", description: "그림(삽화·개념도·인포그래픽·아이콘·사진풍 이미지)을 그려 달라는 요청이면 이 도구로 그립니다. Workbench 설정에서 정한 엔진(Codex의 GPT Image 또는 Gemini)이 그려 작업 폴더 images/에 저장하고 이 대화에 그림 카드로 보여 주며, 답에 저장한 파일 경로가 옵니다. 90초 안에 다 못 그리면 그림 id가 오니 wait_picture로 기다리세요.", inputSchema: { type: "object", properties: { brief: { type: "string", description: "그릴 내용(한국어나 영어). 그리는 쪽은 이 대화를 모르니 무엇을 어떻게 그릴지 구체적으로 씁니다." }, template: { type: "string", description: "템플릿 이름이나 id(선택): 개념도, 인포그래픽, CMDS 일러스트, 아이콘 묶음, 사진처럼, 또는 picture_templates의 것." }, aspect: { type: "string", enum: ["auto", "landscape", "portrait", "square"], description: "비율(선택): auto 자동, landscape 가로, portrait 세로, square 정사각." }, transparent: { type: "boolean", description: "투명 배경(선택)." } }, required: ["brief"], additionalProperties: false } },
  { name: "wait_picture", description: "draw_picture가 아직 그리는 중이라고 한 그림을 다시 기다립니다(최대 90초). 다 그렸으면 저장한 파일 경로가 옵니다.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "picture_templates", description: "draw_picture의 template에 쓸 수 있는 그림 템플릿 목록(사람이 만든 것 포함).", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
];

function call(name, input) {
  const given = input && typeof input === "object" ? input : {};
  if (name === "draw_picture" && typeof given.brief === "string") {
    const args = ["draw", given.brief];
    if (typeof given.template === "string" && given.template.trim()) args.push("--template", given.template);
    if (typeof given.aspect === "string" && given.aspect.trim()) args.push("--aspect", given.aspect);
    if (given.transparent === true) args.push("--transparent");
    return ask([...args, "--mcp"], "");
  }
  if (name === "wait_picture" && typeof given.id === "string") return ask(["wait", given.id, "--mcp"], "");
  if (name === "picture_templates") return ask(["templates"], "");
  return { code: 1, stdout: "", stderr: "workbench-draw: " + USAGE + "\n" };
}

if (argv[0] === "mcp" && argv.length === 1) mcp();
else if (!argv.length || argv[0] === "--help" || argv[0] === "-h") {
  say(argv.length ? 1 : 2, USAGE + "\n");
  process.exitCode = argv.length ? 0 : 2;
} else {
  const result = ask(argv[0] === "wait" || argv[0] === "templates" ? argv : ["draw", ...argv], "");
  say(1, result.stdout);
  say(2, result.stderr);
  process.exitCode = result.code;
}
`;

function drawSpec(able: (session: Session) => boolean, drawer: (session: Session) => DrawEngine | null): ConversationToolSpec {
  return {
    name: "workbench-draw", folder: "draw-tool", keyName: "Workbench 그림 키", keyPrefix: "draw-key", env: "WORKBENCH_DRAW", usage: DRAW_USAGE,
    notHere: NOT_HERE, tail: DRAW_TAIL, maxRequest: 64 * 1024, maxInput: 16 * 1024, maxArgs: 200, maxArg: 4_000, takesArgs: true,
    waitMs: COMMAND_WAIT_MS,
    eligible: (session) => drawEligible(session, drawer),
    // (0.6.3) A Codex conversation whose pictures Gemini draws is told to use the tool instead of its image tool.
    instructions: (session) => (!able(session) ? null : session.provider === "codex" ? CODEX_DRAW_VIA_TOOL : drawInstructionsFor(drawer(session))),
    plain: isPlainDrawCommand,
  };
}

export type DrawToolOptions = Omit<BotToolOptions, "commands"> & {
  images: DrawImages;
  /** Codex's status as it is now (installed, whether it can draw). */
  codex: () => ProviderStatus | null;
  /** Tests: how long one call waits for its picture. */
  waitMs?: number;
  /** (0.6.3) Which engine draws a conversation's pictures (설정 › 그림을 그릴 엔진); absent: its own engine (Claude: Codex). */
  drawer?: (session: Session) => DrawEngine | null;
  /** (0.6.3 G3) The setting and what each engine can do now; absent (tests): Codex draws for Claude, each engine for itself. */
  engines?: () => DrawEngines;
};

/** `workbench-draw` for Claude and Gemini conversations, and the one line for Codex conversations (0.6.2 B3). */
export class DrawTool extends ConversationTool {
  private readonly codex: () => ProviderStatus | null;
  private readonly drawer: (session: Session) => DrawEngine | null;
  private readonly unavailable: (session: Session | undefined) => string | null;

  constructor(options: DrawToolOptions) {
    const { images, codex, waitMs, drawer, engines, ...rest } = options;
    const draws = drawer ?? (engines ? (session: Session) => drawerOf(engines(), session) : ownDrawer);
    // Why nobody can draw for this conversation now, or null: with the setting, only when no engine can draw at all (a
    // named engine that cannot draw is asked about on the card); without it, as 0.6.2 (Codex).
    const unavailable = (session: Session | undefined) => {
      if (!engines) return drawUnavailable(codex());
      if (!session) return null;
      const now = engines();
      const resolved = resolveFor(now, session);
      if ("none" in resolved) return NO_DRAW_ENGINE;
      // The set engine cannot draw and neither can the other: why (nothing to ask the person on a card).
      if ("unavailable" in resolved && !resolved.other) return now.why[resolved.unavailable] ?? NO_DRAW_ENGINE;
      return null;
    };
    super(drawSpec((session) => unavailable(session) === null, draws), { ...rest, commands: drawCommands(images, { unavailable: (sessionId) => unavailable(rest.sessions().get(sessionId)), waitMs }) });
    this.codex = codex;
    this.drawer = draws;
    this.unavailable = unavailable;
  }

  /** Gemini learns of the tool from its MCP server: offered only while drawing can work. */
  override mcpServers(session: Session) {
    return this.unavailable(session) ? [] : super.mcpServers(session);
  }

  /** The other engine tools' hooks with this one added; a Codex conversation that can draw gets its one line. */
  override hooks(base: BrowserEngineHooks): BrowserEngineHooks {
    const inner = super.hooks(base);
    return {
      ...inner,
      extraInstructions: (session) => {
        const text = inner.extraInstructions?.(session) ?? null;
        if (session.provider !== "codex" || session.archivedAt || this.codex()?.imageGeneration === false || this.drawer(session) !== "codex") return text;
        return [text, CODEX_DRAW_LINE].filter(Boolean).join("\n\n");
      },
    };
  }
}
