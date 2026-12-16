import { useEffect, useState } from "react";
import type { TalkTopic } from "@workbench/contracts";

// 0.6.4 E5: a topic the person just answered on its row (「이 노트는 꺼내지 않기」) stays on the lists for a moment with the
// row's own line, after the gateway's list no longer has it — otherwise the line is never seen (the list is read again
// at once and the row leaves with it). Nothing is decided here; the gateway already set the topic aside.

/** How long the row stays with its line. */
export const LEAVE_MS = 4_000;
const leaving = new Map<string, TalkTopic>();
const listeners = new Set<() => void>();
const told = () => { for (const listener of listeners) listener(); };

/** The row of this topic stays for LEAVE_MS on every list that shows it. */
export function leaveSoon(topic: TalkTopic) {
  leaving.set(topic.id, topic);
  told();
  setTimeout(() => { if (leaving.get(topic.id) === topic) { leaving.delete(topic.id); told(); } }, LEAVE_MS);
}

/** The list's topics with the leaving ones it no longer has, in their place. */
export function useLeaving(topics: readonly TalkTopic[]): TalkTopic[] {
  const [, setTick] = useState(0);
  useEffect(() => {
    const listener = () => setTick((count) => count + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  const have = new Set(topics.map((topic) => topic.id));
  return [...topics, ...[...leaving.values()].filter((topic) => !have.has(topic.id))];
}
