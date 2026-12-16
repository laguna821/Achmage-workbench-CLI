import { readFileSync } from "node:fs";
import { writeAtomic } from "./atomic-write.ts";

// The sites the person allowed the AI's browser to open under 자동 (0.6.4). Until now such a card was answered for one
// conversation only and forgotten at the gateway's next start, so every conversation asked about the same site again.
// The list holds host names only (and the word for a web search), never addresses or page content.

/** What a web search is kept as: it has no host of its own to name. */
export const SEARCH_SITE = "search:";

export class BrowserSites {
  private readonly file: string;
  private hosts: Set<string>;

  constructor(file: string) {
    this.file = file;
    this.hosts = new Set(read(file));
  }

  has(host: string): boolean {
    return this.hosts.has(host.toLowerCase());
  }

  /** Remember a site the person allowed; kept across conversations and restarts. */
  allow(host: string) {
    const key = host.toLowerCase();
    if (!key || this.hosts.has(key)) return;
    this.hosts.add(key);
    try { writeAtomic(this.file, `${JSON.stringify({ hosts: [...this.hosts].sort() }, null, 1)}\n`); } catch { /* remembered for this run */ }
  }

  list(): string[] {
    return [...this.hosts].sort();
  }
}

function read(file: string): string[] {
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as { hosts?: unknown };
    return Array.isArray(kept.hosts) ? kept.hosts.filter((host): host is string => typeof host === "string" && host.length > 0 && host.length < 300).map((host) => host.toLowerCase()) : [];
  } catch {
    return [];
  }
}
