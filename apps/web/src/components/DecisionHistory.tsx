import type { ReactNode } from "react";

/** Completed choices stay available without taking a line of the conversation for each decision. */
export function DecisionHistory({ count, reveal, role, children }: { count: number; reveal?: boolean; /** 0.6.4 W4: "log" inside a conversation (a run line). */ role?: "log"; children: ReactNode }) {
  return (
    <details className="decision-history" open={reveal || undefined} data-role={role}>
      <summary>정함 {count}건</summary>
      {children}
    </details>
  );
}
