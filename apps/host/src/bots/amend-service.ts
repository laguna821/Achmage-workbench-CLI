import { randomUUID } from "node:crypto";
import {
  AMEND_LEFT_LINE, CARD_CHANGED, CARD_PLACE_LABEL, CREATOR_REENTRY_LABEL, REFRAME_RESET_LINE, SHORTEN_DAYS, isReentry,
  type AmendPreview, type ApprovalGrant, type CardPlace, type CreatorReentry, type GrantDraft, type JournalEntry, type PersonCard, type PersonLedger,
  type PlanAmendment, type ProjectProposal, type ProposalRevision, type RunConditions, type Session, type ShortenAnswer, type ShortenOffer,
  type Team, type TeamMember, type ToolsAnswer, type ToolsSheet, type TranscriptItem, type WorkbenchEvent, type Work, type WorkflowRun,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { amendCard, inflightCard, shortenCard } from "./amend-cards.ts";
import { changedLines, diffPlan, grantDiff, inFlight, planSteps, sameLines, type PlanDiff } from "./amend-plan.ts";
import { priorResults } from "./amend-results.ts";
import type { AmendStore, ToolsRecheck } from "./amend-store.ts";
import { planFacts, planKey, type LedgerRunFacts } from "./ledger-count.ts";
import type { ProvisionService } from "./provision-service.ts";
import { recheckLines, toolsChanges, toolsItems, toolsKey, type ToolsSnapshot } from "./retool-rules.ts";
import type { RunService } from "./run-service.ts";
import type { BotService } from "./service.ts";
import { shortenApplies, shortenItems, shortenLines } from "./shorten-rules.ts";
import { approvedTeamPlan } from "./team-plan.ts";
import type { BotStore } from "./store.ts";

// 0.5.8 unit 55a — 남은 계획 고치기 (B3), 다음에는 더 짧게 (Z5), 도구가 바뀌면 다시 묻기 (Z6). The END of the creator's four
// re-entries (bots/reentry.ts): an approved re-entry revision is applied here — and nothing else changes a plan, a run, a
// team or a grant. The 0.5.7 approval stays THE mechanism: `BotService.approve(id, hash)` binds the revision; what the
// person saw beside it (the grant revision compared with and the widening lines) is written as the amendment's intent IN
// THE SAME TRANSACTION as that approval, so an approval never exists without the lines it was given for.
//
// Applying is ONE recorded transition (RunService.amendRun: steps, run, team, grant, this record and the journal in one
// database transaction). A gateway killed before it comes back with the approval and applies it at start (`resumeAll`);
// killed inside it, the transaction never happened. Nothing is sent inside it: the run goes on (or stays paused) after.

const DAY = 86_400_000;
const ENDED = new Set(["done", "cancelled"]);

export type AmendGrants = {
  get(grantId: string): ApprovalGrant | null;
  /** A new revision of the grant (the broker's `widen`: validated, recorded with the plan revision's hash). */
  revise(grantId: string, draft: GrantDraft, hash: string): void;
  /** A member's conversation under the team's grant (idempotent). */
  bind(sessionId: string, grantId: string): void;
};

export type AmendOptions = {
  store: AmendStore;
  bots: BotStore;
  service: BotService;
  runs: RunService;
  provisions: ProvisionService;
  /** The gateway database's transaction (`Store.transaction`, nests). */
  transaction: <T>(run: () => T) => T;
  works: () => ReadonlyMap<string, Work>;
  sessions: () => ReadonlyMap<string, Session>;
  publish: (event: WorkbenchEvent) => void;
  subscribe?: (listener: (event: WorkbenchEvent) => void) => () => void;
  scrub: (text: string) => string;
  grants?: AmendGrants | null;
  /** The ledger (bots/ledger-service.ts `runLedger`) — 「더 짧게」 reads its records. */
  ledger?: { runLedger(runId: string): PersonLedger; /** The note's 사람의 장부 made again (its 「잘 끝난 조건」 line). */ writeNote?(workId: string): Promise<void> } | null;
  /** Writes the plan revision as the note's 작전지도 (marked span; never the person's own section). */
  writePlan?: (workId: string, proposalId: string, revision: ProposalRevision, number: number) => { written: boolean; problem: string | null };
  /** An expert's role note (역할.md) — Z6 lists its 「다시 살필 절차」. */
  roleNote?: (expertId: string) => string | null;
  /** The installed build (Z6 compares it). */
  build?: () => string | null;
  /** A line of the person into a creator conversation (the phone's 「남은 계획 고치기」 while that creator interviews). */
  say?: (sessionId: string, requestId: string, text: string) => Promise<unknown>;
  /** scripts/amend-check.ts only (WORKBENCH_AMEND_FAULT=approved): the gateway dies right after an approval is recorded. */
  fault?: (point: "approved") => void;
  /** A notice into a member's conversation (「이 일감에서 빠짐」). */
  notice?: (sessionId: string, item: TranscriptItem) => void;
  now?: () => number;
};

const one = (text: string, max = 80) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const placeSuffix = (place: CardPlace | null) => (place ? ` · ${CARD_PLACE_LABEL[place]}에서 정함` : "");
type Finished = PlanAmendment & { finished?: boolean; added?: string[]; left?: string[] };

export class AmendService {
  private readonly options: AmendOptions;
  private readonly unsubscribe: (() => void) | null;
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private readonly endedSeen = new Set<string>();

  constructor(options: AmendOptions) {
    this.options = options;
    this.unsubscribe = options.subscribe?.((event) => this.observe(event)) ?? null;
  }

  close() { this.closed = true; this.unsubscribe?.(); }

  /** Hooks main.ts hands in once the broker, the experts and the build are there. */
  set(patch: Partial<Pick<AmendOptions, "grants" | "roleNote" | "build" | "notice" | "say" | "writePlan" | "ledger">>) { Object.assign(this.options, patch); }

  private now() { return this.options.now?.() ?? Date.now(); }
  private get bots() { return this.options.bots; }
  private changed(workId: string | null, proposalId: string | null, runId: string | null = null) {
    this.options.publish({ type: "bots.changed", proposalId, workId, runId, cards: true });
  }
  /** One amendment change at a time (approvals, choices, applying, the run's events). */
  private serial<T>(work: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.catch(() => undefined);
    return next;
  }
  async settled() { for (let round = 0; round < 10; round += 1) { const before = this.chain; await before; if (before === this.chain) return; } }

  // ── what the records say ─────────────────────────────────────────────────────────────────────

  /** What the 0.5.7 approve route answers, for a re-entry (no provisioning: the run takes it). */
  approvalOf(proposalId: string) {
    const record = this.bots.record(proposalId)!;
    return { proposalId, hash: record.approvedHash, provisionId: record.provisionId, approvedAt: record.approvedAt, state: record.state };
  }

  /** The project's live team (the tools sheet and the phone's routes name a project). */
  liveTeam(workId: string): Team | null { return this.bots.provisions.liveTeam(workId) ?? null; }

  /** A re-entry proposal is this service's (its approval card, its applying). */
  owns(proposalId: string): boolean {
    const record = this.bots.record(proposalId);
    return Boolean(record && isReentry(record.entrance));
  }

  private team(record: Pick<ProjectProposal, "workId" | "reentry">): Team | null {
    const provisions = this.bots.provisions;
    const byRef = record.reentry?.teamId ? provisions.team(record.reentry.teamId) : null;
    if (byRef) return byRef;
    const byRun = record.reentry?.runId ? this.bots.runs.run(record.reentry.runId) : null;
    if (byRun) return provisions.team(byRun.teamId);
    return record.workId ? provisions.teams(record.workId).find((team) => team.state !== "disbanded") ?? null : null;
  }

  /** The team's live run (the re-entry's own when still live). */
  private liveRun(team: Team | null, record?: Pick<ProjectProposal, "reentry">): WorkflowRun | null {
    if (!team) return null;
    const own = record?.reentry?.runId ? this.bots.runs.run(record.reentry.runId) : null;
    if (own && own.teamId === team.id && !ENDED.has(own.state)) return own;
    return this.bots.runs.runs(team.workId).find((run) => run.teamId === team.id && !ENDED.has(run.state)) ?? null;
  }

  /** The plan revision a team runs now: its amended plan, else its live / latest run's, else the one it was made from. */
  planOf(team: Team): { proposalId: string; revision: ProposalRevision; number: number } | null {
    return approvedTeamPlan(this.bots, team);
  }

  /** The grant in force (its draft and revision), else the plan's grant the team runs (no grant feature). */
  private grantNow(team: Team | null): { draft: GrantDraft; revision: number | null } | null {
    const grant = team?.grantId ? this.options.grants?.get(team.grantId) ?? null : null;
    if (grant) {
      const { files, commands, network, tools, effects, engines, budget } = grant;
      return { draft: { files, commands, network, tools, effects, engines, budget }, revision: grant.revision };
    }
    const plan = team ? this.planOf(team) : null;
    return plan ? { draft: plan.revision.grant, revision: null } : null;
  }

  private revisionOf(proposalId: string, hash?: string | null): { revision: ProposalRevision; number: number } | null {
    const revisions = this.bots.revisions(proposalId);
    const want = hash ?? revisions.at(-1)?.hash ?? null;
    const index = revisions.findIndex((entry) => entry.hash === want);
    return index >= 0 ? { revision: revisions[index]!, number: index + 1 } : null;
  }

  private resultsFor(team: Team, revision: ProposalRevision) {
    const revisions = new Map<string, ProposalRevision>();
    const runs = this.bots.runs.runs(team.workId).filter((run) => run.teamId === team.id);
    const ids = new Set([team.proposalId, ...runs.flatMap((run) => [run.proposalId, ...(run.amendments ?? []).map((row) => row.proposalId)])]);
    for (const id of ids) if (id) for (const entry of this.bots.revisions(id)) revisions.set(entry.hash, entry);
    return runs.flatMap((run) => priorResults(run, revision, (hash) => revisions.get(hash) ?? null));
  }

  reviewResult(proposalId: string, id: string, hash: unknown, choice: unknown, reason: unknown, place: CardPlace) {
    const amendment = this.options.store.get(proposalId);
    const result = amendment?.results?.find((item) => item.id === id);
    if (!amendment || !result || !["applied", "kept"].includes(amendment.state) || amendment.hash !== hash) throw new HttpError(409, "review_changed", "검토할 판이 바뀌었습니다. 다시 열어 주세요.");
    if ((choice !== "keep" && choice !== "revise") || typeof reason !== "string" || !reason.trim() || reason.length > 1000) throw new HttpError(400, "review_reason", "그대로 쓰거나 고칠 이유를 1,000자 안으로 적어 주세요.");
    if (result.decision) {
      if (result.decision.choice === choice && result.decision.reason === reason.trim()) return this.preview(proposalId);
      throw new HttpError(409, "review_decided", "이 판의 결과에는 이미 판단을 남겼습니다.");
    }
    const decision = { choice: choice as "keep" | "revise", reason: reason.trim(), place, at: this.now() };
    this.options.transaction(() => {
      this.options.store.save({ ...amendment, results: amendment.results!.map((item) => item.id === id ? { ...item, decision } : item) });
      this.bots.runs.addEntry({ id: randomUUID(), workId: amendment.workId, runId: result.runId, stepId: result.stepId, attempt: result.attempt, action: "review_result",
        actor: { kind: "person" }, who: "사람", kind: "decided", place, at: decision.at, title: `${result.seq}단계 · 개정 뒤 결과 재검토`, checked: result.path ?? "결과",
        judgement: null, decision: `${choice === "keep" ? "그대로 사용" : "필요한 부분 수정"} · ${decision.reason}${placeSuffix(place)}`, next: null,
        evidence: result.artifactId ? [{ kind: "document", artifactId: result.artifactId, revision: result.revision }] : result.path && result.sha256 ? [{ kind: "file", path: result.path, sha256: result.sha256 }] : [] }, `amend:${proposalId}:result:${id}`);
    });
    this.options.runs.project(amendment.workId);
    void this.options.ledger?.writeNote?.(amendment.workId).catch(() => undefined);
    this.changed(amendment.workId, proposalId, result.runId);
    return this.preview(proposalId);
  }

  /** What approving would do now (the plan panel and the card show the same). */
  preview(proposalId: string): AmendPreview {
    const record = this.bots.record(proposalId);
    if (!record || !isReentry(record.entrance)) throw new HttpError(404, "amend_missing", "고친 계획을 찾지 못했습니다.");
    const amendment = this.options.store.get(proposalId);
    const current = this.revisionOf(proposalId, record.approvedHash ?? null);
    const team = this.team(record);
    const run = this.liveRun(team, record);
    const grant = this.grantNow(team);
    const empty: AmendPreview = { proposalId, entrance: record.entrance as CreatorReentry, hash: current?.revision.hash ?? null, runId: run?.id ?? null, teamId: team?.id ?? null, changes: [], plan: [], grantRevision: grant?.revision ?? null, grant: { widening: [], narrowing: [] }, inFlight: [], membersAdded: [], membersRemoved: [], state: amendment?.state ?? "open", line: "" };
    if (!current) return { ...empty, line: "아직 고친 판이 없습니다." };
    const { revision } = current;
    empty.results = amendment?.results ?? (team && !amendment ? this.resultsFor(team, revision) : []);
    const gd = grant ? grantDiff(grant.draft, revision.grant) : { widening: [], narrowing: [] };
    if (!run) {
      const base = team ? this.planOf(team) : null;
      const lines = base ? [`이 팀의 다음 일감부터 이 판(단계 ${revision.steps.length}개)으로 갑니다. 지금 판: 단계 ${base.revision.steps.length}개.`] : [];
      return { ...empty, grant: gd, plan: lines, line: team ? "돌고 있는 일감이 없습니다. 승인하면 이 팀의 다음 일감이 이 판으로 갑니다." : "이 계획의 팀을 찾지 못했습니다. 승인하면 기록으로 남습니다." };
    }
    const diff = this.diff(run, revision, team, record);
    return {
      ...empty, changes: diff.changes, plan: diff.plan, grant: gd, membersAdded: diff.membersAdded, membersRemoved: diff.membersRemoved,
      inFlight: diff.ask.map((step) => ({ stepId: step.id, seq: step.seq, role: step.role ?? "팀원", line: diff.changes.find((change) => change.seq === step.seq)?.line ?? "" })),
      line: `승인하면 일감 「${one(run.title, 60)}」의 남은 단계가 이 판으로 바뀝니다. 끝난 단계는 그대로입니다.${gd.widening.length ? ` 허락 범위가 ${gd.widening.length}줄 넓어집니다.` : ""}`,
    };
  }

  private diff(run: WorkflowRun, revision: ProposalRevision, team: Pick<Team, "members"> | null, record: Pick<ProjectProposal, "entrance" | "reentry">): PlanDiff {
    return diffPlan(run, revision, team, { reframeStepId: record.entrance === "reframe" ? record.reentry?.stepId ?? null : null });
  }

  // ── cards (the one list: card-service.ts asks this service for its kinds) ───────────────────────

  cards(): PersonCard[] {
    const cards: PersonCard[] = [];
    const works = this.options.works();
    const now = this.now();
    for (const record of this.bots.list(null)) {
      if (!isReentry(record.entrance)) continue;
      const amendment = this.options.store.get(record.id);
      const open = ["draft", "offered", "interviewing"].includes(record.state);
      const stale = amendment?.state === "stale";
      if (!open && !stale) continue;
      if (open && record.snoozedUntil && record.snoozedUntil > now) continue;
      const current = this.revisionOf(record.id, stale ? record.approvedHash : null);
      if (!current || !current.revision.roles.length || !current.revision.steps.length) continue;
      const preview = this.preview(record.id);
      const team = this.team(record);
      const run = preview.runId ? this.bots.runs.run(preview.runId) : null;
      const work = record.workId ? works.get(record.workId) : undefined;
      cards.push(amendCard({ proposalId: record.id, workId: record.workId ?? null, work: work?.title ?? null, runTitle: run?.title ?? null, number: current.number, revision: current.revision,
        plan: this.options.service.plan(record.id, current.revision, current.number), preview, paused: Boolean(run?.paused), at: current.revision.at, scrub: this.options.scrub, folder: work?.cwd ?? null, again: stale }));
      void team;
    }
    for (const amendment of this.options.store.open()) {
      if (amendment.state !== "choosing") continue;
      const record = this.bots.record(amendment.proposalId);
      const current = record ? this.revisionOf(record.id, amendment.hash) : null;
      const team = record ? this.team(record) : null;
      const run = this.liveRun(team, record ?? undefined);
      if (!record || !current || !run) continue;
      const diff = this.diff(run, current.revision, team, record);
      if (!diff.ask.length) continue;
      const work = works.get(run.workId);
      cards.push(inflightCard({ proposalId: record.id, workId: run.workId, work: work?.title ?? null, runId: run.id, runTitle: run.title, number: current.number, revisionTitle: current.revision.title,
        steps: diff.ask.map((step) => ({ step, line: diff.changes.find((change) => change.seq === step.seq)?.line ?? "" })), at: amendment.updatedAt, scrub: this.options.scrub, folder: work?.cwd ?? null }));
    }
    for (const offer of this.options.store.openOffers()) {
      if (offer.createdAt + SHORTEN_DAYS * DAY <= now) { this.options.store.saveOffer({ ...offer, state: "gone", updatedAt: now }); continue; }
      const run = this.bots.runs.run(offer.runId);
      const work = works.get(offer.workId);
      cards.push(shortenCard({ offer, work: work?.title ?? null, runTitle: run?.title ?? "일감", scrub: this.options.scrub, folder: work?.cwd ?? null }));
    }
    return cards;
  }

  /** A decision on one of this service's cards (card-service.ts `decideFrom` already checked the revision). */
  decide(card: PersonCard, choiceId: string, place: CardPlace): Promise<string> {
    return this.serial(async () => {
      const where = `${CARD_PLACE_LABEL[place]}에서`;
      if (card.kind === "amend_approval") {
        const proposalId = card.subject.proposalId!;
        const label = `${CREATOR_REENTRY_LABEL[(this.bots.record(proposalId)?.entrance ?? "amend") as CreatorReentry]} · 고친 판`;
        if (choiceId === "snooze") {
          this.options.service.snooze(proposalId);
          this.decided(card.subject.workId, card.subject.runId ?? null, label, "고친 판을 내일까지 미뤘습니다. 일감은 지금 계획대로 갑니다.", "나중에", place, `amend:${proposalId}:snooze:${card.revision}`);
          return `${where} 나중에로 미뤘습니다.`;
        }
        if (choiceId === "decline") {
          const amendment = this.options.store.get(proposalId);
          if (amendment?.state === "stale") this.options.store.save({ ...amendment, state: "kept", problem: "허락 범위가 바뀐 뒤 다시 승인하지 않아 쓰지 않았습니다.", updatedAt: this.now() });
          else this.options.service.decline(proposalId);
          this.decided(card.subject.workId, card.subject.runId ?? null, label, "고친 판을 쓰지 않기로 했습니다. 아무것도 바뀌지 않았습니다.", "하지 않기", place, `amend:${proposalId}:decline`);
          return `${where} 하지 않기로 했습니다.`;
        }
        const preview = this.preview(proposalId);
        const open = this.bots.current(proposalId)?.revision.openQuestions.some((question) => !question.answer) ?? false;
        return `${where} 승인했습니다. ${await this.approveNow(proposalId, preview.hash, { grantRevision: preview.grantRevision, widening: preview.grant.widening, proceed: open, place })}`;
      }
      if (card.kind === "amend_inflight") {
        const proposalId = card.subject.proposalId!;
        const amendment = this.options.store.get(proposalId);
        if (!amendment || amendment.state !== "choosing") throw new HttpError(409, "card_changed", CARD_CHANGED);
        const seqs = card.basis.lines.map((line) => Number(/^(\d+)단계/.exec(line)?.[1])).filter((seq) => Number.isFinite(seq));
        const stop = choiceId === "stop" ? seqs : choiceId.startsWith("stop:") ? [Number(choiceId.slice(5))] : [];
        const keep = seqs.filter((seq) => !stop.includes(seq));
        const run = amendment.runId ? this.bots.runs.run(amendment.runId) : null;
        const attempts = (run?.steps ?? []).filter((step) => seqs.includes(step.seq)).map(({ id: stepId, seq, attempt }) => ({ stepId, seq, attempt }));
        this.options.store.save({ ...amendment, state: "approved", choice: { keep, stop, place, at: this.now(), attempts }, updatedAt: this.now() });
        const applied = await this.applyNow(proposalId);
        return `${where} ${stop.length ? `${stop.join(", ")}단계는 멈추고 새 계획대로` : "하던 단계는 그대로 끝내게 두고"} 고친 계획을 적용했습니다.${applied?.problem ? ` (${applied.problem})` : ""}`;
      }
      if (card.kind === "shorten_suggestion") return this.answerShorten(card.id.slice("shorten:".length), choiceId, place);
      throw new HttpError(409, "card_changed", CARD_CHANGED);
    });
  }

  // ── B3: approving and applying ──────────────────────────────────────────────────────────────────

  /**
   * The 0.5.7 PC route's approval of a re-entry revision (POST /api/bots/proposals/:id/approve). The screen sends the grant
   * revision it showed; when the grant in force moved since and the widening lines differ, it is refused like a changed
   * proposal (the person sees the lines as they are now first). Without a grant revision a widening plan is refused: the
   * widening lines must be on what the person approves.
   */
  approveRoute(proposalId: string, hash: unknown, grantRevision: unknown, proceed: boolean, place: CardPlace): Promise<{ line: string; amendment: PlanAmendment | null }> {
    return this.serial(async () => {
      const preview = this.preview(proposalId);
      if (typeof hash === "string" && preview.hash && hash !== preview.hash) throw new HttpError(409, "proposal_changed", "제안이 바뀌었습니다. 다시 확인해 주세요.");
      const shown = typeof grantRevision === "number" ? grantRevision : grantRevision === null ? null : undefined;
      if (preview.grant.widening.length && (shown === undefined || shown !== preview.grantRevision)) throw new HttpError(409, "grant_changed", "허락 범위가 넓어지는 판입니다. 넓어지는 줄이 보이는 화면에서 다시 승인해 주세요(허락 범위가 그사이 바뀌었을 수 있습니다).");
      const line = await this.approveNow(proposalId, typeof hash === "string" ? hash : null, { grantRevision: preview.grantRevision, widening: preview.grant.widening, proceed, place });
      return { line, amendment: this.options.store.get(proposalId) };
    });
  }

  /** The intent (what the person saw) and the 0.5.7 approval in ONE transaction; then applied. */
  private async approveNow(proposalId: string, hash: string | null, seen: { grantRevision: number | null; widening: string[]; proceed: boolean; place: CardPlace }): Promise<string> {
    const record = this.bots.record(proposalId);
    if (!record || !record.workId) throw new HttpError(404, "amend_missing", "고친 계획을 찾지 못했습니다.");
    const before = this.options.store.get(proposalId);
    const at = this.now();
    // The same approval again (a second press, the PC and a messenger at once): the same result, nothing written twice.
    if (before && before.state !== "intent" && before.state !== "stale" && record.approvedHash && (hash === null || hash === record.approvedHash)) {
      const again = await this.applyNow(proposalId);
      return again?.state === "choosing" ? "지금 일하는 단계를 어떻게 할지 한 장의 카드로 묻습니다." : "이미 승인한 판입니다.";
    }
    if (before?.state === "stale") {
      // Approving again with the lines as they are now (the hash is already approved).
      this.options.store.save({ ...before, state: "approved", grantRevision: seen.grantRevision, widening: seen.widening, place: seen.place, problem: null, updatedAt: at });
    } else {
      const team = this.team(record);
      this.options.transaction(() => {
        const approvedHash = hash ?? this.bots.current(proposalId)?.revision.hash ?? null;
        this.options.store.save({ proposalId, hash: approvedHash ?? "", entrance: record.entrance as CreatorReentry, workId: record.workId!, teamId: team?.id ?? null, runId: this.liveRun(team, record)?.id ?? null,
          state: "intent", grantRevision: seen.grantRevision, widening: seen.widening, choice: null, place: seen.place, lines: [], problem: null, createdAt: before?.createdAt ?? at, updatedAt: at });
        this.options.service.approve(proposalId, approvedHash, seen.proceed);
        const saved = this.options.store.get(proposalId)!;
        const approved = this.revisionOf(proposalId, saved.hash);
        if (approved) {
          const run = this.liveRun(team, record);
          const approval = this.journalOf(run, record, approved.number, [], seen.place, null, at, record.workId!)[0]!;
          this.bots.runs.addEntry({ ...approval.entry, runId: run?.id ?? record.reentry?.runId ?? null, checked: `고친 판 ${approved.number}을 승인했습니다.` }, approval.key);
        }
        this.options.store.save({ ...saved, state: "approved", updatedAt: at, results: team && approved ? this.resultsFor(team, approved.revision) : [] });
      });
      this.options.fault?.("approved");
    }
    const applied = await this.applyNow(proposalId);
    this.changed(record.workId, proposalId, applied?.runId ?? null);
    if (!applied) return "";
    if (applied.state === "choosing") return "지금 일하는 단계를 어떻게 할지 한 장의 카드로 묻습니다.";
    if (applied.state === "stale") return applied.problem ?? "";
    if (applied.state === "kept") return applied.problem ?? "이 팀의 다음 일감부터 이 판으로 갑니다.";
    return applied.problem ? `적용했습니다. (${applied.problem})` : "남은 단계를 이 판으로 바꾸었습니다. 끝난 단계는 그대로입니다.";
  }

  /** Applies an approved amendment (idempotent; at start for every one left half way). */
  apply(proposalId: string): Promise<PlanAmendment | null> { return this.serial(() => this.applyNow(proposalId)); }

  private async applyNow(proposalId: string): Promise<PlanAmendment | null> {
    let amendment = this.options.store.get(proposalId);
    const record = this.bots.record(proposalId);
    if (!amendment || !record) return amendment;
    if (amendment.state === "applied" || amendment.state === "kept") { await this.finish(amendment); return this.options.store.get(proposalId); }
    // An intent whose approval never happened (a kill between the two is impossible: one transaction; a refusal rolled back).
    if (!record.approvedHash || record.approvedHash !== amendment.hash) return amendment;
    const save = (patch: Partial<PlanAmendment>) => { amendment = { ...amendment!, ...patch, updatedAt: this.now() }; this.options.store.save(amendment); return amendment; };
    if (amendment.state === "intent") save({ state: "approved" });
    const current = this.revisionOf(proposalId, amendment.hash);
    if (!current) return save({ state: "kept", problem: "승인한 판을 찾지 못했습니다." });
    const { revision } = current;
    const team = this.team(record);
    if (!team || team.state === "disbanded") return this.keepPlan(amendment, record, null, revision, team ? "팀을 해산해 이 판은 기록으로만 남깁니다." : "이 계획의 팀을 찾지 못해 기록으로만 남깁니다.");
    // The widening approved must be exactly the widening now (the grant in force may have moved since).
    const grant = this.grantNow(team);
    const gd = grant ? grantDiff(grant.draft, revision.grant) : { widening: [], narrowing: [] };
    if (!sameLines(gd.widening, amendment.widening)) {
      this.changed(record.workId ?? null, proposalId);
      return save({ state: "stale", problem: "허락 범위가 그사이 바뀌어, 넓어지는 줄이 승인할 때와 다릅니다. 지금의 줄로 다시 승인해 주세요." });
    }
    const run = this.liveRun(team, record);
    if (!run) return this.keepPlan(amendment, record, team, revision, null);
    const covered = (seq: number) => Boolean(amendment!.choice && (amendment!.choice.keep.includes(seq) || amendment!.choice.stop.includes(seq)));
    const asked = this.diff(run, revision, team, record).ask;
    if (asked.some((step) => !covered(step.seq))) {
      if (amendment.state !== "choosing") { save({ state: "choosing", runId: run.id, choice: null }); this.changed(run.workId, proposalId, run.id); }
      return amendment;
    }
    // New members' conversations first (idempotent); everything else in ONE transaction.
    const added = this.options.provisions.amendMembers(team, revision, proposalId);
    let applied: PlanAmendment | null = null;
    const done = await this.options.runs.amendRun(run.id, (fresh) => {
      const at = this.now();
      const finalResults = this.resultsFor(team, revision);
      const diff = this.diff(fresh, revision, { members: [...team.members, ...added] }, record);
      if (diff.ask.some((step) => !covered(step.seq))) return null;
      const stop = new Set([...diff.autoStop.map((step) => step.id), ...diff.ask.filter((step) => amendment!.choice?.stop.includes(step.seq)).map((step) => step.id)]);
      const plan = planSteps(diff, stop);
      // A role still doing a step the person let finish keeps its member until then (removed later, by the next amendment).
      const busy = new Set(plan.list.flatMap((entry) => ("keep" in entry && inFlight(entry.keep) ? [entry.keep.role ?? ""] : [])));
      const leaving = diff.membersRemoved.filter((name) => !busy.has(name));
      const members: TeamMember[] = [
        ...team.members.map((member) => (member.state === "active" && leaving.includes(member.name) ? { ...member, state: "released" as const, left: { at, proposalId, line: AMEND_LEFT_LINE } } : member)),
        ...added,
      ];
      const nextTeam: Team = { ...team, members, plan: { proposalId, hash: revision.hash, at }, revision: team.revision + 1, updatedAt: at };
      const lines = [...changedLines(diff.changes), ...diff.plan, ...gd.widening.map((entry) => `허락 범위 넓어짐: ${entry}`), ...gd.narrowing.map((entry) => `허락 범위 좁아짐: ${entry}`)];
      const reframed = record.entrance === "reframe" && record.reentry?.stepId ? { stepId: record.reentry.stepId, goal: one(revision.steps.find((step) => step.seq === diff.pairs.find((pair) => pair.old?.id === record.reentry!.stepId)?.next?.seq)?.instruction ?? revision.goal, 400) } : null;
      const why = `${CREATOR_REENTRY_LABEL[record.entrance as CreatorReentry]}: 고친 판 ${current.number}`;
      return {
        plan, team: nextTeam, revision, proposalId, place: amendment!.place, why, lines, reframed,
        tx: (after) => {
          this.bots.provisions.saveTeam(nextTeam);
          if (team.grantId && this.options.grants && JSON.stringify(grant?.draft) !== JSON.stringify(revision.grant)) this.options.grants.revise(team.grantId, revision.grant, revision.hash);
          applied = { ...amendment!, results: finalResults, state: "applied", runId: after.id, teamId: team.id, lines, problem: null, updatedAt: at };
          this.options.store.save({ ...applied, finished: false, added: added.map((member) => member.id), left: leaving } as Finished);
          this.bots.setState(proposalId, "active", at);
          for (const { entry, key } of this.journalOf(after, record, current.number, lines, amendment!.place, reframed, at, after.workId, amendment!.choice)) this.bots.runs.addEntry(entry, key);
        },
      };
    });
    if (!done) {
      // The run ended meanwhile, or an in-flight step the choice did not cover: look again.
      const again = this.liveRun(team, record);
      if (!again) return this.keepPlan(this.options.store.get(proposalId)!, record, team, revision, null);
      return save({ state: "choosing", runId: again.id, choice: null });
    }
    this.options.runs.project(run.workId);
    const stored = this.options.store.get(proposalId)!;
    await this.finish(stored);
    this.changed(run.workId, proposalId, run.id);
    return applied ?? stored;
  }

  /** No live run: the team's plan moves (its next run uses it), in one transaction with the record and the journal. */
  private keepPlan(amendment: PlanAmendment, record: ProjectProposal | NonNullable<ReturnType<BotStore["record"]>>, team: Team | null, revision: ProposalRevision, problem: string | null): PlanAmendment {
    const at = this.now();
    const number = this.revisionOf(amendment.proposalId, amendment.hash)?.number ?? 0;
    const grant = team ? this.grantNow(team) : null;
    const next: Finished = { ...amendment, state: "kept", teamId: team?.id ?? null, runId: null, problem, lines: [`이 팀의 다음 일감부터 고친 판 ${number}으로 갑니다.`], updatedAt: at, finished: false };
    this.options.transaction(() => {
      if (team && !problem) {
        this.bots.provisions.saveTeam({ ...team, plan: { proposalId: amendment.proposalId, hash: revision.hash, at }, revision: team.revision + 1, updatedAt: at });
        if (team.grantId && this.options.grants && JSON.stringify(grant?.draft) !== JSON.stringify(revision.grant)) this.options.grants.revise(team.grantId, revision.grant, revision.hash);
      }
      this.options.store.save(next);
      for (const { entry, key } of this.journalOf(null, record, number, next.lines, amendment.place, null, at, record.workId ?? amendment.workId)) {
        this.bots.runs.addEntry({ ...entry, runId: record.reentry?.runId ?? null }, key);
      }
    });
    this.options.runs.project(amendment.workId);
    void this.finish(next);
    this.changed(amendment.workId, amendment.proposalId);
    return next;
  }

  /** Human approvals and choices have separate ledger actions. Workbench's change summaries stay informational. */
  private journalOf(run: WorkflowRun | null, record: Pick<ProjectProposal, "id" | "entrance" | "workId">, number: number, lines: string[], place: CardPlace | null, reframed: { stepId: string; goal: string } | null, at: number, workId = run?.workId ?? record.workId ?? "", choice: PlanAmendment["choice"] = null): { entry: JournalEntry; key: string }[] {
    const label = CREATOR_REENTRY_LABEL[record.entrance as CreatorReentry];
    const base = { workId, runId: run?.id ?? null, stepId: null, actor: { kind: "person" as const }, evidence: [], at };
    const out: { entry: JournalEntry; key: string }[] = [{
      key: `amend:${record.id}:approved`,
      entry: { ...base, id: randomUUID(), kind: "decided", action: "amend_approval", place, at: this.bots.record(record.id)?.approvedAt ?? at, who: "사람", title: `${label} · 고친 판 ${number}`, checked: run ? `고친 판 ${number}을 일감 「${one(run.title, 60)}」에 적용했습니다. 끝난 단계는 그대로입니다.` : `고친 판 ${number}을 이 팀의 다음 일감부터 쓰기로 했습니다.`, judgement: null, decision: `새 판을 승인함(사람)${placeSuffix(place)}`, next: null },
    }];
    if (choice) out.push({ key: `amend:${record.id}:choice`, entry: { ...base, id: randomUUID(), kind: "decided", action: "amend_inflight", place: choice.place, at: choice.at, stepAttempts: choice.attempts, ...(choice.attempts?.length === 1 ? { stepId: choice.attempts[0]!.stepId, attempt: choice.attempts[0]!.attempt } : {}), who: "사람", title: `${label} · 하던 단계`, checked: `새 판이 바꾸는, 일하던 단계를 ${choice.stop.length ? `${choice.stop.join(", ")}단계는 멈추고 새 계획대로` : ""}${choice.stop.length && choice.keep.length ? ", " : ""}${choice.keep.length ? `${choice.keep.join(", ")}단계는 그대로 끝내게` : ""} 했습니다.`, judgement: null, decision: `${choice.stop.length ? "멈추고 새 계획대로" : "그대로 끝내게 둠"}(사람)${placeSuffix(choice.place)}`, next: null } });
    lines.forEach((text, index) => out.push({ key: `amend:${record.id}:line:${index}`, entry: { ...base, id: randomUUID(), actor: null, kind: "provisioned", who: "Workbench", title: `${label} · 바뀐 것`, checked: text, judgement: null, decision: null, next: null } }));
    if (reframed) out.push({ key: `amend:${record.id}:reframed`, entry: { ...base, id: randomUUID(), actor: null, kind: "provisioned", who: "Workbench", title: `${label} · 질문을 바꿈`, checked: `${REFRAME_RESET_LINE} 새 목표: ${reframed.goal}`, judgement: null, decision: null, next: null } });
    return out;
  }

  /** A person's decision on one of these cards, in the journal with the place (rule 16 ③). */
  private decided(workId: string | null, runId: string | null, title: string, checked: string, decision: string, place: CardPlace, key: string, action?: JournalEntry["action"]) {
    if (!workId) return;
    this.options.runs.addEntries(workId, [{ key, entry: { id: randomUUID(), workId, runId, stepId: null, kind: "decided", action, place, actor: { kind: "person" }, who: "사람", title, checked, judgement: null, decision: `${decision}(사람)${placeSuffix(place)}`, next: null, evidence: [], at: this.now() } }]);
  }

  /** After the commit, idempotent: new members under the grant, the 「빠짐」 notice, the note's 작전지도, the tools baseline. */
  private async finish(amendment: PlanAmendment) {
    const record = amendment as Finished;
    if (record.finished) return;
    const team = amendment.teamId ? this.bots.provisions.team(amendment.teamId) : null;
    const problems: string[] = [];
    if (team) {
      for (const member of team.members) {
        if (member.state === "active" && member.sessionId && team.grantId && (record.added ?? []).includes(member.id)) { try { this.options.grants?.bind(member.sessionId, team.grantId); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); } }
        if (member.left?.proposalId === amendment.proposalId && member.sessionId) this.options.notice?.(member.sessionId, { kind: "notice", id: `amend-left:${amendment.proposalId}:${member.id}`, level: "info", text: `${AMEND_LEFT_LINE} — 고친 계획에 「${member.name}」 역할이 없어 이 대화는 더 자동 요청을 받지 않습니다. 대화는 그대로 남깁니다.`, at: this.now() } as TranscriptItem);
      }
      const plan = this.revisionOf(amendment.proposalId, amendment.hash);
      if (plan) this.baseline(team, amendment.hash);
      if (plan && this.options.writePlan) {
        try { const written = this.options.writePlan(team.workId, amendment.proposalId, plan.revision, plan.number); if (written.problem) problems.push(written.problem); } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
      }
    }
    // The note is a file: a conflict is said, the record is kept, the next start tries again.
    this.options.store.save({ ...record, finished: problems.length === 0, ...(problems.length ? { problem: [amendment.problem, ...problems].filter(Boolean).join(" ") } : {}) } as Finished);
  }

  /** At the gateway's start: amendments approved but not applied (a kill between) are applied now; unfinished ones finish. */
  async resumeAll(): Promise<void> {
    for (const amendment of this.options.store.open()) await this.apply(amendment.proposalId).catch(() => undefined);
    // An approval whose intent row is missing cannot exist (one transaction); re-entries approved before this unit are not applied.
    for (const amendment of this.options.store.unfinished()) await this.serial(() => this.finish(amendment)).catch(() => undefined);
    for (const job of this.options.store.pendingRechecks()) {
      if (job.state === "sending" && this.bots.current(job.proposalId)) this.finishRecheck(job);
      else if (job.state === "ready" && !job.problem) await this.toolsAnswer(job.teamId, { key: job.key, choice: "recheck" }, job.place).catch(() => undefined);
    }
  }

  /** The run moved: an amendment waiting for the in-flight choice may now apply (its in-flight steps finished). */
  private observe(event: WorkbenchEvent) {
    if (this.closed || event.type !== "bots.changed") return;
    const runId = (event as { runId?: string | null }).runId ?? null;
    if (!runId) return;
    void this.serial(async () => {
      const run = this.bots.runs.run(runId);
      if (!run) return;
      const team = this.bots.provisions.team(run.teamId);
      if (team) this.ensureBaseline(team);
      for (const amendment of this.options.store.open()) if (amendment.state === "choosing" && amendment.runId === runId) await this.applyNow(amendment.proposalId);
      // Once per ended run in this process (the records make both idempotent across restarts).
      if (run.state === "done" && !this.endedSeen.has(run.id)) { this.endedSeen.add(run.id); this.conditions(run); this.shortenFor(run); }
    }).catch(() => undefined);
  }

  // ── messenger / phone: 「남은 계획 고치기: …」 ────────────────────────────────────────────────────────

  /**
   * 「남은 계획 고치기: …」 from a messenger's run 줄기 or the phone's text box: the amend re-entry with the person's line;
   * while an amend creator of this run still interviews, the line goes on to it (the messenger through `continueWith`, so
   * the answer comes back in that place; the screen through `say`).
   */
  async startFrom(place: CardPlace, runId: string, line: string, how: "messenger" | "screen" = "screen", channel?: import("./service.ts").CreatorChannelTurn): Promise<{ proposalId: string; sessionId: string; line: string; continued: boolean }> {
    const text = line.replace(/\s+/g, " ").trim().slice(0, 1_000);
    if (!text) throw new HttpError(400, "amend_line", "무엇을 고칠지 한 줄로 적어 주세요.");
    const run = this.bots.runs.run(runId);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    const open = this.bots.list(run.workId).find((record) => record.entrance === "amend" && record.reentry?.runId === runId && ["draft", "offered", "interviewing"].includes(record.state) && record.creatorSessionId);
    if (open) {
      if (how === "screen") await this.options.say?.(open.creatorSessionId!, `amend-say-${randomUUID()}`, `(${CARD_PLACE_LABEL[place]}에서 사람이 쓴 말) ${text}`);
      return { proposalId: open.id, sessionId: open.creatorSessionId!, continued: true, line: `${CARD_PLACE_LABEL[place]}에서 쓴 말을 고치는 중인 크리에이터 대화에 이어 보냈습니다. 고친 판이 오면 승인할 카드가 옵니다.` };
    }
    const started = await this.options.service.startCreator({ entrance: "amend", runId, lines: [`(${CARD_PLACE_LABEL[place]}에서 사람이 쓴 말) ${text}`], activate: false }, channel);
    const work = started.proposal.workId ? this.options.works().get(started.proposal.workId)?.title ?? null : null;
    return { proposalId: started.proposal.id, sessionId: started.session.id, continued: false,
      line: `${CARD_PLACE_LABEL[place]}에서 「남은 계획 고치기」: 크리에이터를 다시 불렀습니다(${work ? `프로젝트 「${work}」` : "프로젝트"}의 「${started.session.purpose ?? "크리에이터"}」 대화). 고친 판이 오면 바뀌는 것과 허락 범위의 차이를 실은 카드가 옵니다. 그 카드를 승인해야 바뀝니다. 더 말할 것이 있으면 다시 「남은 계획 고치기: …」로 보내 주세요.${started.problem ? ` (${started.problem})` : ""}` };
  }

  // ── Z5: 다음에는 더 짧게 ──────────────────────────────────────────────────────────────────────────

  /** When a repeated run ends: ONE suggestion by rule (or none). */
  shortenFor(run: WorkflowRun): ShortenOffer | null {
    if (this.options.store.offerOf(run.id) || !this.options.ledger || run.state !== "done") return null;
    const key = planKey(run);
    const same = this.bots.runs.runs(run.workId).filter((entry) => entry.state === "done" && planKey(entry) === key);
    if (!shortenApplies(run, same.length)) return null;
    const facts: LedgerRunFacts[] = [];
    for (const entry of same) {
      try { facts.push({ run: entry, ledger: this.options.ledger.runLedger(entry.id), revision: entry.proposalId ? this.revisionOf(entry.proposalId, entry.revisionHash)?.revision ?? null : null }); } catch { /* a run the ledger cannot read is left out */ }
    }
    const items = shortenItems(planFacts(facts), this.options.store.kept(run.revisionHash ?? ""));
    if (!items.length) return null;
    const at = this.now();
    const offer: ShortenOffer = { id: randomUUID(), runId: run.id, workId: run.workId, teamId: run.teamId, planHash: run.revisionHash ?? "", items, state: "open", createdAt: at, updatedAt: at, proposalId: null };
    this.options.transaction(() => {
      this.options.store.saveOffer(offer);
      this.bots.runs.addEntry({ id: randomUUID(), workId: run.workId, runId: run.id, stepId: null, kind: "lesson", action: "shorten_offer", actor: null,
        who: "Workbench", title: "다음에는 더 짧게 · 제안", checked: items.map((item) => item.what).join(" / "), judgement: null, decision: null, next: null, evidence: [], at }, `shorten:${offer.id}:offer`);
    });
    this.options.runs.project(run.workId);
    void this.options.ledger?.writeNote?.(run.workId).catch(() => undefined);
    this.changed(run.workId, null, run.id);
    return offer;
  }

  private async answerShorten(offerId: string, choiceId: string, place: CardPlace): Promise<string> {
    const offer = this.options.store.offer(offerId);
    if (!offer || offer.state !== "open") throw new HttpError(409, "card_changed", CARD_CHANGED);
    const open = offer.items.map((item, index) => ({ item, n: index + 1 })).filter(({ item }) => !item.answer);
    const [answer, n] = choiceId.includes(":") ? [choiceId.split(":")[0] as ShortenAnswer, Number(choiceId.split(":")[1])] : [choiceId as ShortenAnswer, open.length === 1 ? open[0]!.n : NaN];
    const target = open.find((entry) => entry.n === n);
    if (!target || !["remove", "merge", "tool", "keep"].includes(answer)) throw new HttpError(400, "card_choice", "이 카드에서 고를 수 없는 것입니다.");
    const at = this.now();
    const items = offer.items.map((item, index) => (index + 1 === n ? { ...item, answer } : item));
    if (answer === "keep") this.options.store.keep(offer.planHash, target.item.key, at);
    const where = `${CARD_PLACE_LABEL[place]}에서`;
    const word = { remove: "빼기", merge: "합치기", tool: "도구 · 스킬로 바꾸기", keep: "그대로" }[answer];
    this.decided(offer.workId, offer.runId, `다음에는 더 짧게 · ${n}번`, `${target.item.what} — ${target.item.record}`, word, place, `shorten:${offer.id}:${n}`, "shorten_answer");
    void this.options.ledger?.writeNote?.(offer.workId).catch(() => undefined);
    if (items.some((item) => !item.answer)) {
      this.options.store.saveOffer({ ...offer, items, updatedAt: at });
      return `${where} ${n}번은 「${{ remove: "빼기", merge: "합치기", tool: "도구 · 스킬로 바꾸기", keep: "그대로" }[answer]}」로 골랐습니다.`;
    }
    const lines = shortenLines(items);
    if (!lines.length) { this.options.store.saveOffer({ ...offer, items, state: "kept", updatedAt: at }); return `${where} 모두 그대로 두었습니다. 이 판에서는 다시 권하지 않습니다.`; }
    const started = await this.options.service.startCreator({ entrance: "shorten", runId: offer.runId, lines, activate: false });
    this.options.store.saveOffer({ ...offer, items, state: "sent", proposalId: started.proposal.id, updatedAt: at });
    return `${where} 고른 ${lines.length}가지를 크리에이터에게 넘겼습니다. 새 판이 오면 승인해야 다음 일감에 쓰입니다(그 전에는 작전지도가 그대로입니다).`;
  }

  // ── Z6: 도구가 바뀌면 다시 묻기 ────────────────────────────────────────────────────────────────────

  private snapshot(team: Team): ToolsSnapshot {
    const sessions = this.options.sessions();
    return {
      members: team.members.filter((member) => member.state === "active").map((member) => {
        const session = member.sessionId ? sessions.get(member.sessionId) : undefined;
        return { memberId: member.id, role: member.name, provider: session?.provider ?? member.provider, model: (session as { model?: string | null } | undefined)?.model ?? null };
      }),
      build: this.options.build?.() ?? null,
    };
  }

  private baseline(team: Team, planHash: string) { this.options.store.setBaseline(team.id, planHash, this.snapshot(team), this.now()); }

  /** The tools a plan revision runs with, recorded the first time the gateway sees the team under it. */
  ensureBaseline(team: Team) {
    if (team.state === "disbanded") return;
    const plan = this.planOf(team);
    if (plan && !this.options.store.baseline(team.id, plan.revision.hash)) this.baseline(team, plan.revision.hash);
  }

  /** The sheet, the FIRST time the team's plan / run page is opened after a change (then remembered: shown once). */
  toolsOpen(teamId: string, revisit = false, expectedKey?: string): ToolsSheet | null {
    const team = this.bots.provisions.team(teamId);
    if (!team || team.state === "disbanded") return null;
    const plan = this.planOf(team);
    if (!plan) return null;
    const base = this.options.store.baseline(team.id, plan.revision.hash) as ToolsSnapshot | null;
    if (!base) { this.baseline(team, plan.revision.hash); return null; }
    const changes = toolsChanges(base, this.snapshot(team));
    if (!changes.length) return null;
    const key = toolsKey(plan.revision.hash, changes);
    if (expectedKey !== undefined && key !== expectedKey) return null;
    const seen = this.options.store.seen(team.id, key);
    const pending = this.options.store.recheck(team.id, key);
    if (seen && (seen.choice || !revisit && !pending)) return null;
    this.options.store.markSeen(team.id, key, null, this.now());
    const journal = this.bots.runs.journal(team.workId);
    const recheck = plan.revision.roles.flatMap((role) => (role.expertId ? [{ role: role.name, lines: recheckLines(this.options.roleNote?.(role.expertId) ?? null) }] : [])).filter((entry) => entry.lines.length);
    const run = this.liveRun(team);
    return { teamId: team.id, workId: team.workId, runId: run?.revisionHash === plan.revision.hash ? run.id : null, planHash: plan.revision.hash, key, title: plan.revision.title, changes, items: toolsItems(plan.revision, journal, recheck),
      ...(pending ? { pending: { lines: pending.lines, state: pending.state === "sending" ? "check" : "retry" } as const } : {}) };
  }

  /** 그대로 둔다 (remembered) / 다시 살핀다 (→ the tools-changed re-entry with the chosen lines). Nothing changes until approved. */
  async toolsAnswer(teamId: string, answer: Partial<ToolsAnswer>, place: CardPlace): Promise<{ line: string; proposalId: string | null }> {
    const team = this.bots.provisions.team(teamId);
    if (!team) throw new HttpError(404, "team_missing", "팀을 찾지 못했습니다.");
    const store = this.options.store;
    const job = store.transaction(() => {
      const key = answer.key;
      if (typeof key !== "string" || !store.seen(team.id, key)) throw new HttpError(409, "tools_changed", CARD_CHANGED);
      const sheet = this.toolsOpen(team.id, true, key);
      if (!sheet || sheet.key !== key) throw new HttpError(409, "tools_changed", CARD_CHANGED);
      const pending = store.recheck(team.id, key);
      if (answer.choice === "keep" && !pending) { store.markSeen(team.id, key, "keep", this.now()); return null; }
      if (answer.choice !== "recheck") throw new HttpError(pending ? 409 : 400, "tools_choice", pending ? CARD_CHANGED : "그대로 둔다(keep) 또는 다시 살핀다(recheck)를 골라 주세요.");
      const offered = new Set(sheet.items.map((item) => item.text));
      const selection = answer.lines ?? pending?.lines;
      if (!Array.isArray(selection) || !selection.length || selection.length > 20 || selection.some((line) => typeof line !== "string" || !offered.has(line))) throw new HttpError(400, "tools_lines", "지금 보이는 후보에서 다시 살필 줄을 1~20개 골라 주세요.");
      const chosen = new Set(selection), lines = [...offered].filter((line) => chosen.has(line));
      if (pending && JSON.stringify(pending.lines) !== JSON.stringify(lines)) throw new HttpError(409, "tools_reserved", `먼저 고른 줄이 저장되어 있습니다. ${pending.lines.join(" / ")}`);
      return pending ?? store.reserveRecheck({ teamId: team.id, key, proposalId: randomUUID(), runId: sheet.runId, state: "ready", place, lines, packet: null, problem: null });
    });
    if (!job) return { line: "그대로 둡니다. 아무것도 바뀌지 않았습니다.", proposalId: null };
    if (job.state === "sending") {
      if (this.bots.current(job.proposalId)) return this.finishRecheck(job);
      return { line: "저장한 줄의 전달 여부는 크리에이터 대화에서 확인해 주세요. 현재 승인판은 그대로입니다.", proposalId: job.proposalId };
    }
    const lines = job.lines.map((line, i) => i === 0 ? `(${CARD_PLACE_LABEL[job.place]}에서 고름) ${line}` : line);
    let current = job;
    try {
      const started = await this.options.service.startCreator({ entrance: "tools-changed", ...(job.runId ? { runId: job.runId } : { workId: team.workId }), lines, activate: false }, undefined, {
        proposalId: job.proposalId, transaction: (write) => store.transaction(write), packet: job.packet,
        sending: (packet) => {
          current = { ...job, packet, state: "sending", problem: null };
          if (!store.moveRecheck("ready", current)) throw new HttpError(409, "tools_reserved", CARD_CHANGED);
        },
        refused: (error) => { store.moveRecheck("sending", { ...current, state: "ready", problem: error.message }); },
      });
      if (started.sent) return this.finishRecheck(current);
      throw new Error(started.problem ?? "크리에이터가 요청을 받았는지 확인할 수 없습니다.");
    } catch (error) {
      const latest = store.recheck(job.teamId, job.key)!;
      const why = one(this.options.scrub(error instanceof Error ? error.message : String(error)), 240);
      if (latest.state === "ready") {
        store.moveRecheck("ready", { ...latest, problem: why });
        throw new HttpError(503, "tools_retry", `선택한 줄을 보관했습니다. 같은 도구 목록에서 다시 시도해 주세요. ${why}`);
      }
      if (latest.state === "done") return this.finishRecheck(latest);
      store.moveRecheck("sending", { ...latest, problem: why });
      return { line: `선택한 줄을 보관했습니다. 크리에이터 대화에서 전달 여부를 확인해 주세요. ${why}`, proposalId: job.proposalId };
    }
  }

  private finishRecheck(job: ToolsRecheck) {
    const store = this.options.store;
    store.transaction(() => {
      if (store.moveRecheck("sending", { ...job, state: "done", packet: null, problem: null })) store.markSeen(job.teamId, job.key, "recheck", this.now());
    });
    return { line: "크리에이터 대화에 다시 살필 줄을 접수했습니다. 새 판은 승인해야 바뀝니다.", proposalId: job.proposalId };
  }

  // ── a run that ended well: its conditions, by rule ──────────────────────────────────────────────

  conditionsOf(run: WorkflowRun): RunConditions {
    const team = this.bots.provisions.team(run.teamId);
    const sessions = this.options.sessions();
    const ENGINE: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
    const roles = (team?.members ?? []).filter((member) => run.steps.some((step) => step.memberId === member.id)).map((member) => {
      const session = member.sessionId ? sessions.get(member.sessionId) : undefined;
      return { role: member.name, engine: ENGINE[session?.provider ?? member.provider] ?? member.provider, model: (session as { model?: string | null } | undefined)?.model ?? null };
    });
    const forms = [...new Set(run.steps.flatMap((step) => step.outputs.map((output) => /\.([A-Za-z0-9]{1,8})$/.exec(output.path ?? "")?.[1]?.toUpperCase() ?? null)).filter((entry): entry is string => Boolean(entry)))];
    const hands = run.steps.filter((step) => step.state === "verified").map((step) => ({ seq: step.seq, role: step.role ?? "팀원", by: step.rule ? "workbench" as const : step.by === "person" ? "person" as const : "member" as const }));
    const by = { person: "사람", member: "팀원", workbench: "Workbench" } as const;
    const line = [
      `엔진: ${roles.map((entry) => `「${one(entry.role, 30)}」 ${entry.engine}${entry.model ? `(${entry.model})` : "(기본 모델)"}`).join(" · ") || "없음"}`,
      `자료 꼴: ${forms.join(", ") || "기록 없음"}`,
      `누가: ${hands.map((entry) => `${entry.seq}단계 ${by[entry.by]}`).join(" · ") || "기록 없음"}`,
    ].join(" / ");
    return { roles, forms, hands, line };
  }

  /** The closing entry of a run that ended well (all criteria met): the conditions it ran with (once per run). */
  conditions(run: WorkflowRun) {
    if (run.state !== "done" || run.doneCriteria.some((criterion) => criterion.state !== "met")) return;
    const found = this.conditionsOf(run);
    const at = run.endedAt ?? this.now();
    this.options.runs.addEntries(run.workId, [{ key: `run:${run.id}:conditions`, entry: { id: randomUUID(), workId: run.workId, runId: run.id, stepId: null, kind: "lesson", actor: null, who: "Workbench", title: "일감 끝 · 잘 끝난 조건", checked: found.line, judgement: null, decision: null, next: "다음에 같은 일을 맡길 때 이 조건을 먼저 봅니다(도구가 바뀌었으면 다시 살핍니다).", evidence: [], at } }]);
    void this.options.ledger?.writeNote?.(run.workId).catch(() => undefined);
  }
}
