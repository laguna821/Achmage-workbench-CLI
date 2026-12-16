import { fileURLToPath } from "node:url";
import { closeSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import { quotaLine, type GeminiQuota } from "@workbench/contracts";
import type { AcpToolCall } from "./gemini-map.ts";

// 0.6.3 G2: the pictures agy draws itself. agy (1.5.28) draws with a built-in `image-generator` subagent that it calls
// as one ACP step ("Run invoke_subagent", kind other); neither the picture nor its file reaches ACP. The subagent saves
// the picture right in agy's folder for the conversation — `<home>/.gemini/antigravity-cli/brain/<ACP session id>/
// <name>_<ms>.png|jpg` — and agy usually copies it into the project with a command of its own afterwards. The gateway
// watches that folder during a Gemini turn and copies each new picture (never moves it: it is agy's) into the work
// folder's images/, as it does with Codex's pictures (imagegen.ts). Measured in the G0 probe (owner's laptop,
// 2026-12-10): 36–73 s a picture, a PNG with real transparency once and a JPEG once; copies under the conversation's
// `.system_generated/` folder are agy's own records and are not looked at.
// Reading files agy saved on this computer is within the Antigravity terms (§ 6): nothing here touches agy's sign-in.

/**
 * agy's folder of conversations: under the home agy runs with (agy 1.5.28 has no flag that moves it). On Windows that is
 * the user profile even where HOME is set (Git for Windows sets one).
 */
export function agyBrainRoot(env: NodeJS.ProcessEnv, home?: string, platform: NodeJS.Platform = process.platform): string {
  const base = platform === "win32" ? env.USERPROFILE || home || homedir() : env.HOME || env.USERPROFILE || home || homedir();
  return join(base, ".gemini", "antigravity-cli", "brain");
}

const input = (call: AcpToolCall | undefined) => (call?.rawInput && typeof call.rawInput === "object" ? (call.rawInput as Record<string, unknown>) : {});

/** agy's step that starts its image subagent (by the subagent's type, or its role when the type is missing). */
export function isImageSubagent(call: AcpToolCall | undefined): boolean {
  if (!call) return false;
  if (call.name !== "invoke_subagent" && call.title !== "Run invoke_subagent") return false;
  const raw = input(call);
  const kind = typeof raw.TypeName === "string" ? raw.TypeName : typeof raw.Role === "string" ? raw.Role : "";
  return /image/i.test(kind);
}

/** What agy asked its image subagent to draw: the first line of its prompt (agy writes it, usually in English). */
export function subagentBrief(call: AcpToolCall | undefined): string | null {
  const prompt = input(call).Prompt;
  const line = typeof prompt === "string" ? prompt.split("\n").map((entry) => entry.trim()).find(Boolean) : undefined;
  return line ? line.slice(0, 200) : null;
}

/**
 * (0.6.4 G3) agy ends a drawing's answer with a link to the picture in its own folder
 * (`[cat.jpg](file:///…/antigravity-cli/brain/<conversation>/cat.jpg)`). The picture is copied into the project and
 * shown as a card; the link itself leads into agy's private folder and opens nothing here, so only its words stay.
 */
export function withoutBrainLinks(text: string, brainRoot: string): string {
  const inBrain = (uri: string) => {
    try {
      const path = fileURLToPath(uri);
      const way = relative(brainRoot, path);
      return way !== "" && !way.startsWith("..") && !isAbsolute(way);
    } catch { return false; }
  };
  return text
    .replace(/\[([^\]\n]*)\]\((file:\/\/[^)\s]+)\)/g, (whole, words: string, uri: string) => (inBrain(uri) ? (words.trim() || basename(decodeURIComponent(uri))) : whole))
    .replace(/(^|[\s(<])(file:\/\/[^\s)>\]]+)/g, (whole, before: string, uri: string) => (inBrain(uri) ? `${before}${basename(decodeURIComponent(uri))}` : whole));
}

export type BrainPicture = { path: string; name: string; size: number; mtimeMs: number };

const PICTURE = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_PICTURE_BYTES = 60_000_000;

/** The picture files right in one conversation's folder (not its subfolders, never a link), oldest first. */
export function brainPictures(dir: string): BrainPicture[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: BrainPicture[] = [];
  for (const name of names) {
    if (!PICTURE.has(extname(name).toLowerCase())) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > MAX_PICTURE_BYTES) continue;
      found.push({ path, name, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // Gone meanwhile.
    }
  }
  return found.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
}

/** Whether a file's first bytes are a whole picture header yet (PNG, JPEG, WebP): a file still being written is not. */
function looksDrawn(path: string, size: number): boolean {
  if (size < 12) return false;
  const head = Buffer.alloc(12);
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    readSync(fd, head, 0, 12, 0);
  } catch {
    return false;
  } finally {
    if (fd !== null) closeSync(fd);
  }
  if (head.readUInt32BE(0) === 0x89504e47 && head.readUInt32BE(4) === 0x0d0a1a0a) return true;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
  return head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP";
}

/** Files saved just before a turn began still count as its own (agy's clock and ours, a quick picture). */
const SLACK_MS = 2_000;

/**
 * The new pictures of one turn: what was in the folder when the turn began is never returned, nor a file older than
 * the turn; each picture once. A file whose bytes are not a picture yet (agy still writing it) is looked at again
 * on the next call.
 */
export class PictureWatch {
  private readonly dir: string | null;
  private readonly since: number;
  private readonly seen: Set<string>;
  /** The size each new file had at the last look (during the turn a file is taken once its size held still). */
  private readonly sizes = new Map<string, number>();

  constructor(dir: string | null, since: number) {
    this.dir = dir;
    this.since = since;
    this.seen = new Set(dir ? brainPictures(dir).map((picture) => picture.name) : []);
  }

  /**
   * The new pictures since the last call. During the turn (`final` false) a file is taken only once its size is the same
   * as at the previous look (agy may still be writing it); at the turn's end (`final`) every new picture is taken.
   */
  fresh(final = false): BrainPicture[] {
    if (!this.dir) return [];
    const found: BrainPicture[] = [];
    for (const picture of brainPictures(this.dir)) {
      if (this.seen.has(picture.name)) continue;
      if (picture.mtimeMs < this.since - SLACK_MS) {
        this.seen.add(picture.name);
        continue;
      }
      const before = this.sizes.get(picture.name);
      this.sizes.set(picture.name, picture.size);
      if (!final && before !== picture.size) continue;
      if (!looksDrawn(picture.path, picture.size)) continue;
      this.seen.add(picture.name);
      this.sizes.delete(picture.name);
      found.push(picture);
    }
    return found;
  }
}

/** One quota bucket as `agy usage --json` reports it: what is left (0–1) and when it fills again. */
export type AgyQuota = GeminiQuota;
export { quotaLine };

/** The buckets of `agy usage --json` (agy 1.5.28's shape), or null when the text is not that. */
export function parseAgyUsage(json: string): AgyQuota[] | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const groups = (value as { command?: { data?: { groups?: unknown } } } | null)?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  const quotas: AgyQuota[] = [];
  for (const group of groups) {
    const buckets = (group as { buckets?: unknown } | null)?.buckets;
    if (!Array.isArray(buckets)) continue;
    for (const bucket of buckets as Record<string, unknown>[]) {
      const remaining = Number(bucket?.remaining_fraction);
      if (!Number.isFinite(remaining)) continue;
      const reset = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      quotas.push({ name: typeof bucket.name === "string" ? bucket.name : "Gemini", remaining: Math.max(0, Math.min(1, remaining)), resetAt: Number.isFinite(reset) ? reset : null });
    }
  }
  return quotas;
}

/** A failure that reads like a used-up quota or a rate limit (agy's own wording is not known yet: 0.6.3 G0). */
export function looksLikeQuota(text: string | null | undefined): boolean {
  return Boolean(text && /quota|rate.?limit|resource.?exhausted|\b429\b|too many requests|limit (?:reached|exceeded)|한도/i.test(text));
}
