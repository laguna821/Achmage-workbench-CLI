import type { ReactNode } from "react";

/** Completed choices stay available without taking a line of the conversation for each decision. */
export function DecisionHistory({ count, reveal, children }: { count: number; reveal?: boolean; children: ReactNode }) {
  return (
    <details className="decision-history" open={reveal || undefined}>
      <summary>정함 {count}건</summary>
      {children}
    </details>
  );
}
