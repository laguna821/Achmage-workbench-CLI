import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

// The URL half of a mission's precheck (0.5.7 C3): has this web page changed since the last run? No model is called.
// Bounds: http(s) only, no user name or password in the address, GET with no cookie and no credential header, at most
// URL_REDIRECTS redirects (each one checked again), URL_BODY_BYTES read (the rest is not fetched), URL_TIMEOUT_MS.
// Private addresses are refused AFTER resolving the name (and the connection goes to the address that was checked, so
// a name that answers differently the second time cannot slip through): loopback, private ranges, link-local (cloud
// metadata), carrier-grade NAT, multicast, "this network", IPv6 unique-local / link-local and mapped forms of these.
// The gateway had no resolving guard of its own (bots/policy-decide.ts only matches host names), so this is new.
//
// Test seam: `UrlChecker` takes `loopbackPorts` — a test lets its own 127.0.0.1 server through by port. Only code can
// pass it: main.ts builds the checker without it, and nothing in a request or a mission's fields reaches it.

export const URL_BODY_BYTES = 1_048_576;
export const URL_TIMEOUT_MS = 10_000;
export const URL_REDIRECTS = 3;

/** What a mission keeps of a page between runs. */
export type UrlMark = { url: string; etag: string | null; lastModified: string | null; sha256: string | null; status: number };

export type UrlResult = { ok: true; mark: UrlMark; changed: boolean } | { ok: false; why: string };

const v4 = (ip: string) => ip.split(".").map(Number) as [number, number, number, number];

/** True for an address a mission may reach (public unicast); false for anything local, private or special. */
export function publicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) {
    const [a, b] = v4(ip);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (family === 6) {
    const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower) ?? /^(?:0:){5}ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return publicAddress(mapped[1]!);
    if (/^::ffff:/.test(lower) || lower === "::" || lower === "::1" || /^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(lower)) return false;
    if (/^f[cd]/.test(lower) || /^fe[89ab]/.test(lower) || /^ff/.test(lower)) return false;
    if (/^64:ff9b:/.test(lower) || /^2001:db8:/.test(lower) || /^100::/.test(lower)) return false;
    return true;
  }
  return false;
}

const loopback = (ip: string) => (isIP(ip) === 4 ? v4(ip)[0] === 127 : ip === "::1");

/** Why this address may not be watched (null: it may). Checked when a mission is written and before every fetch. */
export function urlProblem(text: string): string | null {
  let url: URL;
  try { url = new URL(text); } catch { return "웹 주소를 알아볼 수 없습니다."; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "웹 주소는 http 또는 https 로 시작해야 합니다.";
  if (url.username || url.password) return "웹 주소에 아이디나 비밀번호를 넣을 수 없습니다.";
  if (text.length > 2_000) return "웹 주소가 너무 깁니다(2,000자까지).";
  return null;
}

export class UrlChecker {
  private readonly loopbackPorts: Set<number>;

  constructor(options: { loopbackPorts?: number[] } = {}) {
    this.loopbackPorts = new Set(options.loopbackPorts ?? []);
  }

  private allowed(ip: string, port: number) {
    return publicAddress(ip) || (loopback(ip) && this.loopbackPorts.has(port));
  }

  /** Fetch the page (bounded) and say whether it changed since `previous`. Never throws. */
  async check(text: string, previous: UrlMark | null): Promise<UrlResult> {
    let current = text;
    const deadline = Date.now() + URL_TIMEOUT_MS;
    for (let hop = 0; hop <= URL_REDIRECTS; hop += 1) {
      const problem = urlProblem(current);
      if (problem) return { ok: false, why: problem };
      const url = new URL(current);
      const port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
      const host = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) && !this.allowed(host, port)) return { ok: false, why: "내부망·이 PC의 주소는 살펴보지 않습니다." };
      const conditional = hop === 0 && previous && previous.url === text;
      let answer: { response: IncomingMessage; body: Buffer | null };
      try {
        answer = await this.get(url, port, conditional ? previous : null, deadline);
      } catch (error) {
        return { ok: false, why: error instanceof Error && error.message === "private" ? "내부망·이 PC의 주소는 살펴보지 않습니다." : "웹 주소에 닿지 못했습니다." };
      }
      const { response, body } = answer;
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && status !== 304) {
        const location = response.headers.location;
        if (!location) return { ok: false, why: "웹 주소가 다른 곳으로 보냈지만 어디인지 알리지 않았습니다." };
        try { current = new URL(location, url).toString(); } catch { return { ok: false, why: "웹 주소가 알아볼 수 없는 곳으로 보냈습니다." }; }
        continue;
      }
      if (status === 304 && previous) return { ok: true, mark: { ...previous }, changed: false };
      if (status < 200 || status >= 300 || !body) return { ok: false, why: `웹 주소가 ${status}로 답했습니다.` };
      const header = (name: string) => { const value = response.headers[name]; return typeof value === "string" ? value.slice(0, 300) : null; };
      const mark: UrlMark = { url: text, etag: header("etag"), lastModified: header("last-modified"), sha256: createHash("sha256").update(body).digest("hex"), status };
      return { ok: true, mark, changed: !previous || previous.url !== text || previous.sha256 !== mark.sha256 };
    }
    return { ok: false, why: `다른 곳으로 ${URL_REDIRECTS}번 넘게 보내서 멈췄습니다.` };
  }

  private get(url: URL, port: number, previous: UrlMark | null, deadline: number): Promise<{ response: IncomingMessage; body: Buffer | null }> {
    const lookup: LookupFunction = (hostname, options, callback) => {
      dnsLookup(hostname, { all: true }, (error, addresses) => {
        if (error) return callback(error, "", 4);
        const list = addresses as { address: string; family: number }[];
        // Every address the name answers must be allowed: a name with one private answer is refused.
        if (!list.length || list.some((entry) => !this.allowed(entry.address, port))) return callback(new Error("private"), "", 4);
        const chosen = list[0]!;
        if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [chosen]);
        callback(null, chosen.address, chosen.family);
      });
    };
    const headers: Record<string, string> = { "user-agent": "Workbench-mission-check/1", accept: "*/*" };
    if (previous?.etag) headers["if-none-match"] = previous.etag;
    if (previous?.lastModified) headers["if-modified-since"] = previous.lastModified;
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
      const timeout = Math.max(1, deadline - Date.now());
      const req = send(url, { method: "GET", headers, lookup, timeout, agent: false }, (response) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) { response.resume(); resolve({ response, body: null }); return; }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          if (size >= URL_BODY_BYTES) return;
          const room = URL_BODY_BYTES - size;
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
          size += Math.min(chunk.length, room);
          // Enough read: the rest of the page is not fetched.
          if (size >= URL_BODY_BYTES) { response.destroy(); resolve({ response, body: Buffer.concat(chunks) }); }
        });
        response.on("end", () => resolve({ response, body: Buffer.concat(chunks) }));
        response.on("error", (error) => (size >= URL_BODY_BYTES ? undefined : reject(error)));
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", reject);
      req.end();
    });
  }
}
