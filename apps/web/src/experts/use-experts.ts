import { useCallback, useEffect, useRef, useState } from "react";
import type { Case, Expert, ExpertView, MissionView, ProposalSummary, StepState, Team, WorkflowRun } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine } from "../team/team-api.ts";
import { expertsApi, missingRoute } from "./experts-api.ts";
import { caseProposals } from "./OfferCard.tsx";

// What the expert screens read, from the routes only, read again when `experts.changed` or `bots.changed` moves a
// counter in state (state.ts). Several screens show the same thing (the list column, the page, 지금): one read per key
// and counters, shared. A paired phone reads too (its routes allow exactly the reads, take / drop, snooze / dismiss).

/** `off`: this gateway has no expert routes. */
export type ReadStatus = "loading" | "ready" | "error" | "off";

/** One expert as its row reads it: what waits for the person (counted), and whether one of its conversations works now. */
export type ExpertRow = { expert: Expert; candidates: number; cases: Case[]; proposals: number };

export type ExpertsData = {
  rows: ExpertRow[];
  /** Open cases (지금's cards; one per case, those the gateway offered). */
  cases: Case[];
  /** 「전문가 만들기」 conversations still being written (entrance A). */
  creating: ProposalSummary[];
  /** (D2) Open proposals that came from a case: 지금's 제안 cards. */
  offers: ProposalSummary[];
  /** Every case (closed too): a card names the expert that found its case. */
  allCases: Case[];
};

const OPEN_CASE = new Set(["open", "offered"]);
const OPEN_PROPOSAL = new Set(["draft", "offered", "interviewing", "approved", "provisioning"]);

/** The experts that found a case (its discoveries). */
export const findersOf = (entry: Case) => [...new Set(entry.discoveries.map((found) => found.expertId))];

export async function readExperts(api: Api): Promise<ExpertsData> {
  const calls = expertsApi(api);
  const [experts, cases, proposals] = await Promise.all([
    calls.list(),
    calls.cases(true).catch(() => [] as Case[]),
    api.isRemote ? Promise.resolve([] as ProposalSummary[]) : calls.proposals().catch(() => [] as ProposalSummary[]),
  ]);
  const open = cases.filter((entry) => OPEN_CASE.has(entry.state) && !entry.mergedInto);
  const offers = caseProposals(proposals);
  const views = await Promise.all(experts.map((expert) => (expert.state === "retired" ? Promise.resolve(null) : calls.view(expert.id).catch(() => null))));
  const rows = experts.map((expert, index) => {
    const mine = open.filter((entry) => findersOf(entry).includes(expert.id));
    const found = new Set(cases.filter((entry) => findersOf(entry).includes(expert.id)).map((entry) => entry.id));
    return {
      expert,
      candidates: views[index]?.candidates.filter((candidate) => candidate.state === "offered").length ?? 0,
      cases: mine,
      proposals: offers.filter((proposal) => proposal.caseId && found.has(proposal.caseId)).length,
    };
  });
  const creating = proposals.filter((proposal) => proposal.entrance === "expert" && OPEN_PROPOSAL.has(proposal.state)).sort((a, b) => b.updatedAt - a.updatedAt);
  return { rows, cases: open, creating, offers, allCases: cases };
}

/** One expert's page: the view, its missions with schedules and runs, its cases (closed ones too), proposals of its cases. */
export type ExpertPageData = { view: ExpertView; missions: MissionView[]; cases: Case[]; proposals: ProposalSummary[];
  /** (D2) The project teams it is lent to: the team, the member's role name and its step's state now. */
  lent: { team: Team; member: string; state: StepState | null }[] };

export async function readExpertPage(api: Api, expertId: string): Promise<ExpertPageData> {
  const calls = expertsApi(api);
  const [view, missions, cases, proposals] = await Promise.all([
    calls.view(expertId),
    calls.missions(expertId).catch(() => []),
    calls.cases(true).catch(() => [] as Case[]),
    api.isRemote ? Promise.resolve([] as ProposalSummary[]) : calls.proposals().catch(() => [] as ProposalSummary[]),
  ]);
  const views = await Promise.all(missions.map((mission) => calls.mission(expertId, mission.id).catch(() => ({ mission, schedules: [], runs: [] }) as MissionView)));
  const teams = api.isRemote ? [] : (await calls.teams().catch(() => [] as Team[])).filter((team) => team.members.some((member) => member.expertId === expertId));
  const lent = await Promise.all(teams.map(async (team) => {
    const member = team.members.find((entry) => entry.expertId === expertId)!;
    const runs = await calls.runs(team.workId).catch(() => [] as WorkflowRun[]);
    const run = runs.filter((entry) => entry.teamId === team.id).sort((a, b) => b.createdAt - a.createdAt)[0];
    const view = run ? await calls.run(run.id).catch(() => null) : null;
    return { team, member: member.name, state: view?.members.find((entry) => entry.memberId === member.id)?.state ?? null };
  }));
  const mine = cases.filter((entry) => findersOf(entry).includes(expertId) && !entry.mergedInto);
  const ids = new Set(mine.map((entry) => entry.id));
  return { view, missions: views, cases: mine, lent, proposals: proposals.filter((proposal) => (proposal.caseId && ids.has(proposal.caseId)) || mine.some((entry) => entry.proposalId === proposal.id)) };
}

type Entry<T> = { version: string; promise: Promise<T> };
const cache = new Map<string, Entry<unknown>>();
function shared<T>(key: string, version: string, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Entry<T> | undefined;
  if (hit && hit.version === version) return hit.promise;
  const promise = read();
  cache.set(key, { version, promise });
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key); });
  return promise;
}
/** Forget what was read (tests; after an action whose answer the screen does not carry). */
export const forgetExpertReads = () => cache.clear();

/** The counters the expert screens follow: experts.changed and bots.changed (cases, proposals). */
export const expertsVersion = (pkm: Record<string, number>) => `${pkm.experts ?? 0}:${pkm.bots ?? 0}`;

function useRead<T>(api: Api | null, key: string | null, version: string, read: (api: Api) => Promise<T>) {
  const [value, setValue] = useState<{ key: string | null; data: T | null; status: ReadStatus; error: string | null }>({ key, data: null, status: "loading", error: null });
  const [bump, setBump] = useState(0);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    if (!api || !key) return;
    if (typeof (api as Partial<Api>).request !== "function") { setValue({ key, data: null, status: "off", error: null }); return; }
    let live = true;
    shared(key, `${version}:${bump}`, () => Promise.resolve().then(() => readRef.current(api))).then(
      (data) => { if (live) setValue({ key, data, status: "ready", error: null }); },
      (error) => { if (live) setValue((current) => ({ key, data: current.key === key ? current.data : null, status: missingRoute(error) ? "off" : "error", error: errorLine(error, "전문가를 읽지 못했습니다.") })); },
    );
    return () => { live = false; };
  }, [api, key, version, bump]);
  const reload = useCallback(() => { if (key) cache.delete(key); setBump((count) => count + 1); }, [key]);
  const mine = value.key === key;
  return { data: mine ? value.data : null, status: mine ? value.status : ("loading" as ReadStatus), error: mine ? value.error : null, reload };
}

export function useExperts(api: Api | null, version: string) {
  return useRead(api, "experts", version, readExperts);
}

export function useExpertPage(api: Api | null, expertId: string | null, version: string) {
  return useRead(api, expertId ? `expert:${expertId}` : null, version, (client) => readExpertPage(client, expertId!));
}
