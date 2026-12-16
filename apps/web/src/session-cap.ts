import type { AccessMode, Session } from "@workbench/contracts";

/**
 * A conversation that goes no further than 자동: an expert's, an ask's — and the AI of a document or a page opened
 * from one (0.6.4 review, finding 4). The gateway holds the cap (sessions.ts `capOf`); this is what the picker shows,
 * so it does not offer or display a 전체 접근 the conversation does not run with. A grant's cap is known only to the
 * gateway, which refuses 전체 접근 with its own words.
 */
export function cappedHere(sessions: Readonly<Record<string, Session | undefined>>, session: Session): boolean {
  const seen = new Set<string>();
  for (let at: Session | undefined = session; at && seen.size < 4 && !seen.has(at.id);) {
    if (at.expert || at.ask) return true;
    seen.add(at.id);
    const parentId: string | null = at.documentAgent?.parentSessionId ?? at.pageAgent?.parentSessionId ?? null;
    at = parentId ? sessions[parentId] : undefined;
  }
  return false;
}

/** The access to show for a conversation: its own, held at 자동 where it is capped. */
export const shownAccess = (access: AccessMode, capped: boolean): AccessMode => (capped && access === "full" ? "auto" : access);
