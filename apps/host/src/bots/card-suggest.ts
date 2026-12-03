import { createHash } from "node:crypto";
import { WIDEN_AFTER, WITHDRAW_AFTER_DAYS, type ApprovalGrant, type GrantDraft, type PermissionRequest, type PolicyAuditRow } from "@workbench/contracts";
import { normalised } from "./limit-rules.ts";

// Widen and withdraw BY THE RECORD (0.5.8 Z2, the old C1; plan rule 7, HC-06): rules over the broker's record
// (`policy_audit`) and a grant's revisions — no model, nothing written. The card service turns what these find into
// system-initiated cards; nothing changes until the person presses (then the broker makes the new grant revision exactly
// as 「범위에 추가」 does, or one without the line).

export type AuditRow = PolicyAuditRow & { requestId: string | null };

/** The same request: its kind and its normalised target (a command line with spaces folded, plus its folder). */
export function requestKey(request: PermissionRequest): string {
  const targets = request.targets.map((target) => normalised(target)).join("\u0000");
  return createHash("sha256").update(JSON.stringify([request.kind, targets, request.cwd ? normalised(request.cwd) : null])).digest("hex").slice(0, 24);
}

export type WidenFinding = { key: string; request: PermissionRequest; sessionId: string; records: { at: number; line: string }[] };

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/**
 * The requests whose last `n` answered holds (newest first) were ALL answered 「이번만 허용」, counting only holds after the
 * person's last 「그대로 두기」 for that request (`keptAt`). A hold row is answered by the person's answer row of the same
 * conversation and turn (`hold:<choice>`, rule `person:<choice>`) recorded after it; an unanswered hold is not counted.
 */
export function widenFindings(rows: readonly AuditRow[], keptAt: (key: string) => number | null, n = WIDEN_AFTER): WidenFinding[] {
  const answers = new Map<string, { choice: string; at: number }[]>();
  for (const row of rows) {
    if (!row.rule?.startsWith("person:") || !row.request.tool?.startsWith("hold:")) continue;
    const turn = `${row.sessionId}\u0000${row.requestId ?? ""}`;
    answers.set(turn, [...(answers.get(turn) ?? []), { choice: row.rule.slice("person:".length), at: row.at }]);
  }
  const byKey = new Map<string, { row: AuditRow; choice: string }[]>();
  for (const row of [...rows].sort((a, b) => b.at - a.at || b.id - a.id)) {
    if (row.decision !== "hold") continue;
    const answer = (answers.get(`${row.sessionId}\u0000${row.requestId ?? ""}`) ?? []).filter((entry) => entry.at >= row.at).sort((a, b) => a.at - b.at)[0];
    if (!answer) continue;
    const key = requestKey(row.request);
    const kept = keptAt(key);
    if (kept !== null && row.at <= kept) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), { row, choice: answer.choice }]);
  }
  const out: WidenFinding[] = [];
  for (const [key, list] of byKey) {
    const last = list.slice(0, n);
    if (last.length < n || !last.every((entry) => entry.choice === "once")) continue;
    out.push({ key, request: last[0]!.row.request, sessionId: last[0]!.row.sessionId, records: last.map((entry) => ({ at: entry.row.at, line: `${day(entry.row.at)} 이번만 허용(사람) — ${entry.row.request.title}` })) });
  }
  return out;
}

export type WithdrawField = "commands" | "tools" | "write" | "readPaths" | "hosts";
export type WithdrawFinding = { key: string; field: WithdrawField; entry: string; since: number; lastUsed: number | null; days: number };

/** The lines of a grant a suggestion may withdraw (the project itself and Workbench's own peers tool are not lines). */
export function grantLines(draft: GrantDraft): { field: WithdrawField; entry: string }[] {
  return [
    ...draft.commands.allow.map((entry) => ({ field: "commands" as const, entry })),
    ...draft.tools.filter((entry) => entry !== "workbench-peers").map((entry) => ({ field: "tools" as const, entry })),
    ...(Array.isArray(draft.files.write) ? draft.files.write.filter((entry) => entry !== "." && entry !== "project").map((entry) => ({ field: "write" as const, entry })) : []),
    ...(draft.files.readPaths ?? []).map((entry) => ({ field: "readPaths" as const, entry })),
    ...(Array.isArray(draft.network.fetch) ? draft.network.fetch.map((entry) => ({ field: "hosts" as const, entry })) : []),
  ];
}

const pathCovers = (entry: string, target: string) => {
  const exact = entry.startsWith("exact:"), tree = entry.startsWith("tree:");
  const path = entry.replace(/^(exact|tree):/, "").replace(/\/+$/, "");
  return exact ? target === path : tree || !exact ? target === path || target.startsWith(`${path}/`) : false;
};
const hostOf = (target: string) => { try { return new URL(target.includes("://") ? target : `https://${target}`).host; } catch { return target; } };

/** Whether an allow row used this line (by the rule's own name for commands and tools; by target for paths and hosts). */
export function usedBy(row: AuditRow, field: WithdrawField, entry: string): boolean {
  if (row.decision !== "allow" || !row.rule) return false;
  switch (field) {
    case "commands": return row.rule === `commands:${entry}`;
    case "tools": return row.rule === `tools:${entry}` || row.rule === `tools:${entry.replace(/^mcp:/, "")}`;
    case "write": return row.rule.startsWith("files.write") && row.request.targets.some((target) => pathCovers(entry, target));
    case "readPaths": return row.rule.startsWith("files.read") && row.request.targets.some((target) => pathCovers(entry, target));
    case "hosts": return row.rule === "network.hosts" && row.request.targets.some((target) => hostOf(target) === entry || hostOf(target).split(":")[0] === entry);
  }
}

/**
 * Lines of an active grant that have been in it for `days` and were not used in the last `days` (by the record rows
 * passed in, which must reach back that far). `keptAt`: the person's last 「그대로 두기」 for that line — after it the line
 * is offered again only when it was used since and then rested `days` again.
 */
export function withdrawFindings(grant: ApprovalGrant, revisions: readonly { revision: number; draft: GrantDraft; at: number }[], rows: readonly AuditRow[], now: number, keptAt: (key: string) => number | null, days = WITHDRAW_AFTER_DAYS): WithdrawFinding[] {
  if (grant.state !== "active") return [];
  const span = days * 86_400_000;
  const out: WithdrawFinding[] = [];
  for (const line of grantLines(grant)) {
    const key = createHash("sha256").update(JSON.stringify([line.field, line.entry])).digest("hex").slice(0, 24);
    // When the line first appeared in the grant's revisions held without a break up to now.
    let since: number | null = null;
    for (const revision of [...revisions].sort((a, b) => a.revision - b.revision)) {
      const present = grantLines(revision.draft).some((entry) => entry.field === line.field && entry.entry === line.entry);
      if (present && since === null) since = revision.at;
      if (!present) since = null;
    }
    since ??= grant.createdAt;
    if (now - since < span) continue;
    const used = rows.filter((row) => usedBy(row, line.field, line.entry)).map((row) => row.at);
    const lastUsed = used.length ? Math.max(...used) : null;
    if (lastUsed !== null && now - lastUsed < span) continue;
    const kept = keptAt(key);
    if (kept !== null && (lastUsed === null || lastUsed <= kept)) continue;
    out.push({ key, field: line.field, entry: line.entry, since, lastUsed, days });
  }
  return out;
}
