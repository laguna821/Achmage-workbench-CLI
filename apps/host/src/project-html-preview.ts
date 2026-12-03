import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".png": "image/png", ".apng": "image/apng", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".avif": "image/avif", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff",
  ".ttf": "font/ttf", ".otf": "font/otf", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav",
};
const maxBytes = 128 * 1024 * 1024;
// Cookies belong to a host, including other ports on loopback. The opaque document can load
// its scripts, fonts and data from this read-only listener without seeing local cookies.
function contentPolicy(origin: string) {
  return `default-src 'none'; sandbox allow-scripts; script-src ${origin} 'unsafe-inline'; style-src ${origin} 'unsafe-inline'; font-src ${origin} data:; img-src ${origin} data: blob:; media-src ${origin} blob:; connect-src ${origin}; worker-src 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri ${origin}`;
}

function visibleParts(path: string) {
  return !isAbsolute(path) && !/[\\:\0]/.test(path) && path.split("/").every(part => part.length > 0 && !part.startsWith("."));
}
export function projectHtmlPath(path: string) {
  return path.length < 4096 && visibleParts(path.replace(/^(?:\.\/)+/, "")) && /\.html?$/i.test(path);
}
function inside(root: string, path: string) {
  const part = relative(root, path);
  return part.length > 0 && !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

type Binding = { directory: string; server: Server; base: string; allow(path: string): boolean };

/** A separate loopback origin per session and directory. Only the entry's directory serves web assets.
 * No directory listing, gateway cookies, credentials, upload methods or gateway routes are exposed. */
export class ProjectHtmlPreviews {
  private readonly active = new Map<string, Binding>();

  async open(sessionId: string, cwd: string, path: string, allow: (canonicalPath: string) => boolean): Promise<string> {
    if (!projectHtmlPath(path)) throw new Error("프로젝트 기준 상대 HTML 경로를 입력하세요. 예: slides/index.html");
    const root = await realpath(cwd);
    const file = resolve(root, path);
    if (!inside(root, file) || !allow(file) || await realpath(file).catch(() => null) !== file || !(await lstat(file)).isFile()) {
      throw new Error("프로젝트 안의 일반 HTML 파일을 찾지 못했습니다.");
    }
    const directory = dirname(file);
    const previous = this.active.get(sessionId);
    if (previous?.directory === directory) { previous.allow = allow; return previous.base + encodeURIComponent(basename(file)); }
    if (!previous && this.active.size >= 64) throw new Error("열린 프로젝트 미리보기가 많습니다. 사용이 끝난 탭을 닫아 주세요.");
    const prefix = "/preview/" + randomBytes(24).toString("base64url") + "/";
    const server = createServer(async (req, res) => {
      try {
        const addr = server.address();
        if (!addr || typeof addr === "string" || req.headers.host !== "127.0.0.1:" + addr.port
          || !["GET", "HEAD"].includes(req.method ?? "") || !req.url?.startsWith(prefix)) { res.writeHead(404).end(); return; }
        const name = decodeURIComponent(req.url.slice(prefix.length).split("?")[0]!);
        const source = resolve(directory, name);
        const type = types[extname(name).toLowerCase()];
        if (!visibleParts(name) || !type || !inside(directory, source) || !this.active.get(sessionId)?.allow(source) || await realpath(source) !== source) { res.writeHead(404).end(); return; }
        const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const info = await handle.stat();
          const current = await lstat(source);
          if (!info.isFile() || info.size > maxBytes || info.ino !== current.ino || info.dev !== current.dev || await realpath(source) !== source) {
            res.writeHead(404).end(); return;
          }
          res.writeHead(200, { "Content-Type": type, "Content-Length": info.size, "Content-Security-Policy": contentPolicy("http://127.0.0.1:" + addr.port), "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Access-Control-Allow-Origin": "null", "Cross-Origin-Resource-Policy": "cross-origin" });
          if (req.method === "HEAD" || !info.size) { res.end(); return; }
          const stream = handle.createReadStream({ autoClose: false, end: info.size - 1 });
          await new Promise<void>((done, reject) => {
            res.once("close", done); stream.once("error", reject); stream.pipe(res);
          }).finally(() => stream.destroy());
        } finally { await handle.close(); }
      } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
    });
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); ready(); });
    });
    server.unref();
    const addr = server.address();
    if (!addr || typeof addr === "string") { server.close(); throw new Error("프로젝트 미리보기 주소를 열지 못했습니다."); }
    const base = "http://127.0.0.1:" + addr.port + prefix;
    this.close(sessionId);
    this.active.set(sessionId, { directory, base, server, allow });
    return base + encodeURIComponent(basename(file));
  }

  has(sessionId: string) { return this.active.has(sessionId); }

  /** For selecting the applicable browser policy; checking the rule itself happens in owns(). */
  isBound(sessionId: string, url: string) {
    const base = this.active.get(sessionId)?.base;
    return Boolean(base && url.startsWith(base));
  }
  owns(sessionId: string, url: string) {
    const binding = this.active.get(sessionId);
    if (!binding || !url.startsWith(binding.base)) return false;
    try {
      const path = decodeURIComponent(url.slice(binding.base.length).split(/[?#]/, 1)[0]!);
      return projectHtmlPath(path) && binding.allow(resolve(binding.directory, path));
    } catch { return false; }
  }
  close(sessionId: string) {
    const binding = this.active.get(sessionId);
    if (binding) { this.active.delete(sessionId); binding.server.close(); binding.server.closeAllConnections(); }
  }
  shutdown() { for (const id of this.active.keys()) this.close(id); }
}
