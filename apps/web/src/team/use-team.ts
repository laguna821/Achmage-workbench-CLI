import { useCallback, useEffect, useRef, useState } from "react";
import type { ApprovalGrant, ProposalSummary, ProposalView, ProvisionOperation, RunView, RunWaitingList, Team } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine, notThere, pcOnly, teamApi } from "./team-api.ts";

// What the screens read of a project's team: the live team, its latest run (as its card reads it), the
// proposals made in the project, the team's grant and, while a team is being made, the provisioning. Read from
// the routes only, and read again when `bots.changed` moves the counter in state (state.ts). Several screens
// show the same project at once (the list column, the project page): one read per project and counter.

/** `off`: this gateway has no team routes. `pc`: an older gateway that kept the team routes to the PC (refused a phone). */
export type TeamStatus = "loading" | "ready" | "error" | "off" | "pc";

export type WorkTeam = {
  team: Team | null;
  /** The last team made here when none is live now (해산한 팀). */
  disbanded: Team | null;
  run: RunView | null;
  proposals: ProposalSummary[];
  /** An approved proposal still being made into a team. */
  making: { proposal: ProposalSummary; provision: ProvisionOperation | null } | null;
  grant: ApprovalGrant | null;
};

const OPEN = new Set(["draft", "offered", "interviewing"]);
const MAKING = new Set(["approved", "provisioning"]);
const latest = <T extends { createdAt?: number; updatedAt?: number }>(items: T[]) => [...items].sort((a, b) => (b.createdAt ?? b.updatedAt ?? 0) - (a.createdAt ?? a.updatedAt ?? 0))[0] ?? null;

/** The proposal a creator is still writing in this project (entrance B or C), newest first. */
export const openProposal = (proposals: ProposalSummary[]) => [...proposals].filter((entry) => OPEN.has(entry.state)).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;

export async function readWorkTeam(api: Api, workId: string): Promise<WorkTeam> {
  const calls = teamApi(api);
  const [teams, proposals, grants] = await Promise.all([
    calls.teams(workId),
    calls.proposals(workId).catch(() => [] as ProposalSummary[]),
    calls.grants(workId).then((answer) => answer.grants).catch(() => [] as ApprovalGrant[]),
  ]);
  const live = latest(teams.filter((entry) => entry.state !== "disbanded"));
  const disbanded = live ? null : latest(teams.filter((entry) => entry.state === "disbanded"));
  let run: RunView | null = null;
  if (live) {
    const runs = await calls.runs(workId).catch(() => []);
    const mine = latest(runs.filter((entry) => entry.teamId === live.id));
    if (mine) run = await calls.run(mine.id).catch(() => null);
  }
  let making: WorkTeam["making"] = null;
  const approved = [...proposals].filter((entry) => MAKING.has(entry.state)).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (approved && !live) {
    const view = await calls.proposal(approved.id).catch(() => null);
    const provisionId = view?.proposal.provisionId ?? null;
    making = { proposal: approved, provision: provisionId ? await calls.provision(provisionId).catch(() => null) : null };
  }
  const grant = live?.grantId ? grants.find((entry) => entry.id === live.grantId) ?? null : null;
  return { team: live, disbanded, run, proposals, making, grant };
}

type Entry<T> = { version: number; promise: Promise<T> };
const cache = new Map<string, Entry<unknown>>();

/** One read per key and counter, shared by every screen that asks for it. */
function shared<T>(key: string, version: number, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Entry<T> | undefined;
  if (hit && hit.version === version) return hit.promise;
  const promise = read();
  cache.set(key, { version, promise });
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}

/** Forget what was read (tests; a person's action whose answer the screen does not carry). */
export const forgetTeamReads = (key?: string) => (key ? cache.delete(key) : cache.clear());

function useRead<T>(api: Api | null, key: string | null, version: number, read: (api: Api) => Promise<T>) {
  const [value, setValue] = useState<{ key: string | null; data: T | null; status: TeamStatus; error: string | null }>({ key, data: null, status: "loading", error: null });
  const [bump, setBump] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!api || !key) return;
    // 0.5.8 54c: a paired phone reads its own projects' teams too (the gateway admits PHONE_ROUTES only).
    // A client without the plain request call (a stand-in of another screen's test) has no team routes either.
    if (typeof (api as Partial<Api>).request !== "function") { setValue({ key, data: null, status: "off", error: null }); return; }
    let live = true;
    shared(key, version * 1000 + bump, () => Promise.resolve().then(() => readRef.current(api))).then(
      (data) => { if (live) setValue({ key, data, status: "ready", error: null }); },
      (error) => { if (live) setValue((current) => ({ key, data: current.key === key ? current.data : null, status: notThere(error) ? "off" : pcOnly(error) ? "pc" : "error", error: errorLine(error, "프로젝트 팀을 읽지 못했습니다.") })); },
    );
    return () => { live = false; };
  }, [api, key, version, bump]);
  const reload = useCallback(() => { if (key) cache.delete(key); setBump((value) => value + 1); }, [key]);
  const mine = value.key === key;
  return { data: mine ? value.data : null, status: mine ? value.status : "loading" as TeamStatus, error: mine ? value.error : null, reload };
}

export function useWorkTeam(api: Api | null, workId: string | null, version: number) {
  return useRead(api, workId ? `work:${workId}` : null, version, (client) => readWorkTeam(client, workId!));
}

export function useProposal(api: Api | null, proposalId: string | null, version: number) {
  return useRead<ProposalView>(api, proposalId ? `proposal:${proposalId}` : null, version, (client) => teamApi(client).proposal(proposalId!));
}

export function useWaiting(api: Api | null, version: number) {
  return useRead<RunWaitingList>(api, "waiting", version, (client) => teamApi(client).waiting());
}

export function useProvision(api: Api | null, provisionId: string | null, version: number) {
  return useRead<ProvisionOperation>(api, provisionId ? `provision:${provisionId}` : null, version, (client) => teamApi(client).provision(provisionId!));
}

/** Every bots.changed moves this (state.ts). */
export const botsVersion = (pkm: Record<string, number>) => pkm.bots ?? 0;
