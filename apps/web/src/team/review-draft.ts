import type { ProposalRevision, TeamReviewOptions, TeamReviewRole, TeamStartReview } from "@workbench/contracts";

export function reviewDefaults(plan: ProposalRevision, options: TeamReviewOptions): TeamStartReview {
  return { localAccess: true, instructions: "", roles: plan.roles.map(role => {
    const defaults = options.defaults[role.name];
    return { key: "role:" + role.name, source: role.name, name: role.name, duty: role.duty, leaves: role.leaves,
      provider: defaults?.provider ?? role.provider, model: defaults?.model ?? null, effort: defaults?.effort ?? null,
      access: "inherit", browser: true, writePaths: null, instructions: "" };
  }), assignments: plan.steps.map(step => "role:" + step.role) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const roleFields = ["name", "duty", "leaves", "provider", "model", "effort", "instructions", "access", "browser", "writePaths", "projectReadsOnly", "excludedMcp"] as const;
export type ReviewConflict = { key: string; field: typeof roleFields[number] | "assignment"; value: unknown; label: string };
export type ReviewEdits = { hash: string; base: TeamStartReview; draft: TeamStartReview; conflicts: ReviewConflict[] };

export function reconcileReview(hash: string, base: TeamStartReview, saved?: ReviewEdits | null): ReviewEdits {
  if (!saved) return { hash, base, draft: base, conflicts: [] };
  if (saved.hash === hash) return saved;
  const conflicts: ReviewConflict[] = [];
  const roles: TeamReviewRole[] = [];
  for (const current of base.roles) {
    const before = saved.base.roles.find(r => r.key === current.key);
    const mine = saved.draft.roles.find(r => r.key === current.key);
    if (!before) { roles.push(current); continue; }
    if (!mine) continue;
    const changes = Object.fromEntries(roleFields.filter(field => !same(before[field], mine[field])).map(field => {
      if (!same(current[field], before[field]) && !same(current[field], mine[field])) conflicts.push({ key: current.key, field, value: current[field], label: current.name });
      return [field, mine[field]];
    }));
    roles.push({ ...current, ...changes });
  }
  for (const mine of saved.draft.roles) {
    if (base.roles.some(r => r.key === mine.key)) continue;
    const before = saved.base.roles.find(r => r.key === mine.key);
    if (!before || !same(before, mine)) roles.push({ ...mine, source: null });
  }
  const assignments = base.assignments.map((value, i) => {
    const previous = saved.base.assignments[i], mine = saved.draft.assignments[i];
    if (mine === undefined || mine === previous) return value;
    if (value !== previous && value !== mine) conflicts.push({ key: String(i), field: "assignment", label: (i + 1) + "단계", value });
    return mine;
  });
  return { hash, base, conflicts, draft: { roles, assignments, instructions: saved.draft.instructions, localAccess: saved.draft.localAccess } };
}

export function loadReview(key: string): ReviewEdits | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") as ReviewEdits | null;
    return saved && Array.isArray(saved.base?.roles) && Array.isArray(saved.draft?.roles) && Array.isArray(saved.draft.assignments) && Array.isArray(saved.conflicts) ? saved : null;
  } catch { return null; }
}
