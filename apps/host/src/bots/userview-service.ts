import { randomUUID } from "node:crypto";
import {
  REQUEST_LIMIT, type CardPlace, type HandonView, type ProposalRevision, type Received, type RequestStarted, type Team, type UserExpert, type UserTeam, type WorkbenchEvent, type WorkflowRun,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { HandonStore } from "./bundle-store.ts";
import type { BotStore } from "./store.ts";
import { approvedTeamPlan } from "./team-plan.ts";
import { forEngine, LINE_BREAKERS } from "./text-guard.ts";

// 쓰는 사람의 보기 (0.5.8 unit 55b, E1). A VIEW: it decides what the screen shows first, nothing else. No route answers
// differently in either view and no permission differs (the same routes, the same grant, the same cards); the view is
// kept per team (by its project) and per expert as the person last chose it; a team or an expert that came in a bundle
// opens in the user's view until the person chooses otherwise.
//
// The request line (「무엇을 맡길까요」) starts a run of the team's APPROVED plan revision — the same plan, the same team,
// the same grant — with the person's words as the run's request (RunService.startRun with a request; every step's request
// carries them as the person's instruction). One run at a time per team: while one goes on, the line says so.

const ENDED = new Set(["done", "cancelled", "failed"]);

export type UserViewDeps = {
  store: HandonStore;
  bots: BotStore;
  teams: (workId: string | null) => Team[];
  runs: { runs: (workId: string | null) => WorkflowRun[]; startRun: (team: Team, revision: ProposalRevision, request: NonNullable<WorkflowRun["request"]>, proposalId: string) => string };
  works: () => ReadonlyMap<string, { id: string; title: string; archivedAt?: number | null }>;
  experts: { get: (id: string) => { id: string; name: string; state: string; deskSessionId: string | null } | null; keeps: (id: string) => string; desk: (id: string) => { id: string } } | null;
  /** A request the person typed (the expert's desk conversation). */
  send: (sessionId: string, requestId: string, text: string) => Promise<unknown>;
  received: { byProposal: (proposalId: string) => Received | null; byExpert: (expertId: string) => Received | null };
  publish: (event: WorkbenchEvent) => void;
  now?: () => number;
  /** The secret scan of the request line (with the shared normaliser, `forEngine`). */
  scrub?: (text: string) => string;
};

export const subjectKey = (subject: { kind: "team"; workId: string } | { kind: "expert"; expertId: string }) => (subject.kind === "team" ? `work:${subject.workId}` : `expert:${subject.expertId}`);

/** The person's line as a request: one line, no hidden characters, bounded. */
export function requestText(value: unknown, scrub: (text: string) => string = (text) => text): string {
  if (typeof value !== "string") throw new HttpError(400, "request_text", "맡길 일을 한 줄로 적어 주세요.");
  // M1 (review): it goes to engines — the shared normaliser: hidden characters out first, then the secret scan.
  const text = forEngine(value, scrub).replace(LINE_BREAKERS, " ").replace(/\s+/g, " ").trim();
  if (!text) throw new HttpError(400, "request_text", "맡길 일을 한 줄로 적어 주세요.");
  if (text.length > REQUEST_LIMIT) throw new HttpError(400, "request_text", `맡길 일은 ${REQUEST_LIMIT}자까지입니다(지금 ${text.length}자).`);
  return text;
}

export class UserViews {
  private readonly deps: UserViewDeps;
  constructor(deps: UserViewDeps) { this.deps = deps; }
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** The person's choice (one press: 「안을 열어 보기」 / 「쓰는 사람의 보기로」), kept for that team / expert. */
  setView(input: { kind?: unknown; workId?: unknown; expertId?: unknown; view?: unknown }): { view: HandonView } {
    if (input.view !== "user" && input.view !== "maker") throw new HttpError(400, "view", "보기는 user 또는 maker입니다.");
    const subject = input.kind === "team" && typeof input.workId === "string" ? subjectKey({ kind: "team", workId: input.workId })
      : input.kind === "expert" && typeof input.expertId === "string" ? subjectKey({ kind: "expert", expertId: input.expertId }) : null;
    if (!subject) throw new HttpError(400, "view_subject", "어느 팀(workId)이나 전문가(expertId)의 보기인지 알려 주세요.");
    this.deps.store.setView(subject, input.view, this.now());
    this.deps.publish({ type: "bots.changed", proposalId: null, workId: input.kind === "team" ? String(input.workId) : null });
    return { view: input.view };
  }

  /** The live team of a project and its approved revision (null when the project has none). */
  private plan(workId: string): { team: Team; revision: ProposalRevision; proposalId: string; number: number } | { team: Team | null; revision: null; proposalId: null; number: null } {
    const team = this.deps.teams(workId).filter((entry) => entry.state !== "disbanded").sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
    const plan = team && approvedTeamPlan(this.deps.bots, team);
    return team && plan ? { team, ...plan } : { team, revision: null, proposalId: null, number: null };
  }

  private latestRun(team: Team | null, workId: string): WorkflowRun | null {
    if (!team) return null;
    return this.deps.runs.runs(workId).filter((run) => run.teamId === team.id).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
  }

  /** Why a request cannot start now (one plain line), or null. */
  private blocked(workId: string, plan: ReturnType<UserViews["plan"]>, run: WorkflowRun | null): string | null {
    const work = this.deps.works().get(workId);
    if (!work) return "프로젝트를 찾지 못했습니다.";
    if (work.archivedAt) return "보관한 프로젝트입니다.";
    if (!plan.team) return "이 프로젝트에는 팀이 없습니다.";
    if (plan.team.state === "forming") return "팀을 만드는 중입니다. 다 만들어지면 맡길 수 있습니다.";
    if (plan.team.state === "paused") return "팀이 멈춰 있습니다.";
    if (!plan.revision) return "승인한 계획이 없습니다.";
    if (run && !ENDED.has(run.state)) return `앞서 맡긴 일감 「${run.title}」이 아직 끝나지 않았습니다. 끝나면 다음 일을 맡길 수 있습니다.`;
    return null;
  }

  teamView(workId: string): UserTeam {
    const plan = this.plan(workId);
    const run = this.latestRun(plan.team, workId);
    const received = plan.team?.proposalId ? this.deps.received.byProposal(plan.team.proposalId) : null;
    const chosen = this.deps.store.view(subjectKey({ kind: "team", workId }));
    const why = this.blocked(workId, plan, run);
    const example = plan.revision ? `예: ${plan.revision.goalAsResult || plan.revision.goal}` : "";
    return {
      workId, teamId: plan.team?.id ?? null, title: plan.revision?.title ?? this.deps.works().get(workId)?.title ?? "",
      view: chosen?.view ?? (received ? "user" : "maker"), chosen: Boolean(chosen), received,
      plan: plan.revision ? { number: plan.number, hash: plan.revision.hash } : null,
      example, canRequest: !why, why, runId: run?.id ?? null, progress: progressLine(run),
    };
  }

  /** 「맡기기」: a run of the approved plan with the person's words (the place is the route's, never the body's). */
  requestTeam(workId: string, value: unknown, place: CardPlace): RequestStarted {
    const text = requestText(value, this.deps.scrub);
    const plan = this.plan(workId);
    const why = this.blocked(workId, plan, this.latestRun(plan.team, workId));
    if (why || !plan.team || !plan.revision) throw new HttpError(409, "request_blocked", why ?? "맡길 수 없습니다.");
    const runId = this.deps.runs.startRun(plan.team, plan.revision, { id: randomUUID(), text, at: this.now(), place }, plan.proposalId);
    return { runId, sessionId: null, line: `「${plan.revision.title}」 팀에 맡겼습니다.` };
  }

  expertView(expertId: string): UserExpert {
    const experts = this.deps.experts;
    const expert = experts?.get(expertId) ?? null;
    if (!experts || !expert) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    const chosen = this.deps.store.view(subjectKey({ kind: "expert", expertId }));
    const received = this.deps.received.byExpert(expertId);
    const keeps = experts.keeps(expertId);
    const why = expert.state === "retired" ? "퇴역한 전문가입니다." : null;
    return {
      expertId, name: expert.name, view: chosen?.view ?? (received ? "user" : "maker"), chosen: Boolean(chosen), received,
      example: keeps ? `예: ${keeps}` : "예: 이번 주에 읽을 자료를 골라 주세요", canRequest: !why, why, deskSessionId: expert.deskSessionId,
    };
  }

  /** 「맡기기」 to an expert: the person's line goes to its desk conversation (as typed there; the person is the sender). */
  async requestExpert(expertId: string, value: unknown): Promise<RequestStarted> {
    const text = requestText(value, this.deps.scrub);
    const view = this.expertView(expertId);
    if (!view.canRequest) throw new HttpError(409, "request_blocked", view.why ?? "맡길 수 없습니다.");
    const desk = this.deps.experts!.desk(expertId);
    await this.deps.send(desk.id, `handon-${randomUUID()}`, text);
    return { runId: null, sessionId: desk.id, line: `「${view.name}」에게 맡겼습니다.` };
  }
}

/** Progress as one quiet line, by rule from the run's state. */
export function progressLine(run: WorkflowRun | null): string {
  if (!run) return "아직 맡긴 일이 없습니다.";
  const done = run.steps.filter((step) => step.state === "verified" || step.state === "skipped").length;
  const of = `${done}/${run.steps.length}단계`;
  if (run.paused) return `${of} · 멈춰 있습니다`;
  switch (run.state) {
    case "done": return `마쳤습니다 · ${of}`;
    case "cancelled": return `그만두었습니다 · ${of}`;
    case "failed": return `멈췄습니다(실패) · ${of}`;
    case "waiting_person": return `${of} · 내 판단을 기다립니다`;
    case "waiting_tool": return `${of} · 도구 복구를 기다립니다`;
    case "waiting_external": return `${of} · 바깥 회신을 기다립니다`;
    case "needs_check": return `${of} · 결과 확인이 필요합니다`;
    case "planned": return `${of} · 곧 시작합니다`;
    default: {
      const now = run.steps.find((step) => !["verified", "skipped", "pending"].includes(step.state));
      return `${of} · ${now ? `「${now.role ?? "팀원"}」이 하는 중` : "하는 중"}`;
    }
  }
}
