import type { Provider, TranscriptItem } from "@workbench/contracts";

// 0.6.2 E1: when a tool call fails because its MCP server needs a sign-in, the conversation gets a card with 다시 로그인
// (the same connect key as 설정 › 연결). The card only offers the key: no browser is opened, nothing is sent again —
// after signing in the person says "계속" (there is no resend of the last request in the product to reuse).

/** How engines and MCP servers word a missing or expired sign-in (401-shaped). */
const AUTH_FAILURE = /(\b401\b|unauthori[sz]ed|unauthenticated|authenticat(?:e|ion) (?:is )?required|needs?[- ]auth|not logged in|login required|sign[- ]in required|invalid[_ ]token|token (?:has )?expired|expired token|re-?authenticat)/i;

export const needsSignIn = (text: string | null | undefined) => Boolean(text && AUTH_FAILURE.test(text));

/** The card for one server in one turn (the same id again only updates it). */
export function signInCard(provider: Provider, server: string, turnKey: string): Extract<TranscriptItem, { kind: "notice" }> {
  const connector = provider === "claude" && server.startsWith("claude.ai ");
  const shown = connector ? server.slice("claude.ai ".length) : server;
  return { kind: "notice", id: `signin:${provider}:${server}:${turnKey}`, level: "info", text: `${shown} 로그인이 필요합니다`, at: Date.now(), signIn: { provider, server, connector } };
}

/** Claude Code names an MCP tool `mcp__<server>__<tool>` with the server's name made safe; the real name, when known. */
export function claudeServerOf(toolName: string, known: string[]): string | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (!match) return null;
  const safe = match[1]!;
  return known.find((name) => name.replace(/[^A-Za-z0-9_-]/g, "_") === safe) ?? safe;
}

/** Claude Code's stand-in tools for a server that needs a sign-in (`<server> - authenticate (MCP)`). */
export const isClaudeAuthTool = (toolName: string) => /^mcp__.+__(authenticate|complete_authentication)$/.test(toolName);
