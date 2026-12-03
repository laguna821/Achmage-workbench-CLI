import { useEffect, useRef, useState } from "react";
import type { Session } from "@workbench/contracts";
import type { State } from "../state.ts";

/**
 * Open a conversation the gateway just made (a talk, the creator of 해 보자) once this window knows it: the route's
 * answer can arrive before the event that tells the window about the new conversation. Gives up quietly after a while
 * (the conversation is still in its place's list).
 */
export function useOpenWhenKnown(state: State, open: (session: Session) => void) {
  const [pending, setPending] = useState<{ id: string; at: number } | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!pending) return;
    const session = state.sessions[pending.id];
    if (session) { setPending(null); openRef.current(session); return; }
    const timer = window.setTimeout(() => setPending(null), 15_000);
    return () => window.clearTimeout(timer);
  }, [pending, state.sessions]);
  return (sessionId: string) => setPending({ id: sessionId, at: Date.now() });
}

/** The same for a document the gateway just registered (a kept note opened by its path): opened once this window knows it. */
export function useOpenArtifactWhenKnown(state: State, open: (artifactId: string) => void) {
  const [pending, setPending] = useState<string | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!pending) return;
    if (state.artifacts[pending]) { setPending(null); openRef.current(pending); return; }
    const timer = window.setTimeout(() => { setPending(null); openRef.current(pending); }, 5_000);
    return () => window.clearTimeout(timer);
  }, [pending, state.artifacts]);
  return (artifactId: string) => setPending(artifactId);
}
