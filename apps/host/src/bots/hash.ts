import { createHash } from "node:crypto";
import type { ProposalDraft } from "@workbench/contracts";

// A proposal revision's identity (0.5.7 B1): sha256 of the canonical JSON of its content — everything of the
// draft plus `kind` / `targetWorkId` — and never its time, its sender or its readiness. A skill's readiness
// is part of `roles[].skills` in the contract, so a role's skills enter the hash by name only.

/** JSON with object keys sorted at every level, `undefined` left out (as JSON.stringify does), arrays in order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => (entry === undefined ? "null" : canonicalJson(entry))).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}

/** The content a revision's hash covers. */
export function hashedContent(draft: ProposalDraft): unknown {
  return {
    kind: draft.kind,
    targetWorkId: draft.targetWorkId,
    title: draft.title,
    why: draft.why,
    understanding: draft.understanding,
    goal: draft.goal,
    doneCriteria: draft.doneCriteria,
    properties: draft.properties,
    roles: draft.roles.map((role) => ({ ...role, skills: role.skills.map((skill) => skill.name) })),
    steps: draft.steps,
    grant: draft.grant,
    openQuestions: draft.openQuestions,
    // (C4) The expert part of a `new_expert` plan; absent for the team kinds, so their hashes are as before.
    ...(draft.expert ? { expert: draft.expert } : {}),
  };
}

export function revisionHash(draft: ProposalDraft): string {
  return createHash("sha256").update(canonicalJson(hashedContent(draft))).digest("hex");
}

/** The id the provisioning of an approval is keyed on (unit B3): the same approval twice is the same operation. */
export function provisionId(proposalId: string, hash: string): string {
  return createHash("sha256").update(`${proposalId}\0${hash}`).digest("hex");
}
