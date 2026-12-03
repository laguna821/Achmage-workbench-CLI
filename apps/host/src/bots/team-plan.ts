import type { ProposalRevision, Team } from "@workbench/contracts";
import type { BotStore } from "./store.ts";

export type ApprovedTeamPlan = { proposalId: string; revision: ProposalRevision; number: number };

export function planRevision(bots: BotStore, proposalId: string | null | undefined, hash: string | null | undefined): ApprovedTeamPlan | null {
  if (!proposalId || !hash) return null;
  const revisions = bots.revisions(proposalId);
  const index = revisions.findIndex((entry) => entry.hash === hash);
  return index < 0 ? null : { proposalId, revision: revisions[index]!, number: index + 1 };
}

/** Older teams can predate the saved plan pointer. Their most recent run pins the plan in use. */
export function approvedTeamPlan(bots: BotStore, team: Team): ApprovedTeamPlan | null {
  if (team.plan) return planRevision(bots, team.plan.proposalId, team.plan.hash);
  const run = bots.runs.runs(team.workId).find((entry) => entry.teamId === team.id);
  if (run) {
    const pinned = planRevision(bots, run.proposalId, run.revisionHash);
    if (pinned) return pinned;
  }
  const record = team.proposalId ? bots.record(team.proposalId) : null;
  return planRevision(bots, team.proposalId, record?.approvedHash);
}
