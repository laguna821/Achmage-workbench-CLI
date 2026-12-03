import { readEntry } from "./ledger-read.ts";
import {
  LEDGER_LAST_RUNS, LEDGER_VERSION, OUTSIDE_CHOICES, OUTSIDE_LINE_MAX, OUTSIDE_QUESTION, OUTSIDE_ROW_DAYS,
  type CardPlace, type LedgerOutside, type LedgerOutsideRow, type PersonLedger, type ProjectNote, type ProposalRevision,
  type Team, type Work, type WorkbenchEvent, type WorkflowRun, type WorkLedger,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { Span } from "../project-note.ts";
import type { CardStore } from "./card-store.ts";
import type { GrantStore } from "./grant-store.ts";
import { personLedger, planFacts, planKey, type LedgerExtraItem, type LedgerRunFacts, type LedgerSystemItem } from "./ledger-count.ts";
import { FOREIGN_LEDGER, placeLedger } from "./ledger-note.ts";
import { LedgerStore } from "./ledger-store.ts";
import type { BotStore } from "./store.ts";

// The person's ledger in the gateway (0.5.8 unit 51e). It reads what is recorded (runs and their journal, the approved
// plan, the cards' decisions, the grant's record), counts by rule (ledger-count.ts), and when a run ends it writes the
// project note's `## 사람의 장부` (ledger-note.ts) and offers ONE quiet row 「Workbench 밖에서 손으로 고친 것이 있었나요?」.
// It never calls a model, never asks a person anything that stops work, and never writes into a note of a run that ended
// before the ledger first ran here (`since`). A run's end is seen from `bots.changed` and, after a restart, by a sweep.

/** What the system said first, from another unit (invitations, offers…): the ledger adds them up, it does not judge them. */
export type LedgerSystemSource = (scope: { workId: string; runId: string; from: number; until: number }) => LedgerSystemItem[];
/** Steps a later unit records (B1 넘겨받기 / B2 고치기). */
export type LedgerExtraSource = (run: WorkflowRun) => LedgerExtraItem[];

export type LedgerNotes = {
  read: (work: Work) => Pick<ProjectNote, "exists" | "revision" | "source" | "problem">;
  write: (workId: string, summary: string, span: (text: string) => Span | null, revision: number | null) => unknown;
};

export type LedgerServiceOptions = {
  store: LedgerStore;
  bots: BotStore;
  cards: CardStore;
  grants: Pick<GrantStore, "auditRows"> & Partial<Pick<GrantStore, "permissionLoops">>;
  team: (id: string) => Team | null;
  works: () => ReadonlyMap<string, Work>;
  notes: LedgerNotes;
  publish: (event: WorkbenchEvent) => void;
  subscribe: (listener: (event: WorkbenchEvent) => void) => () => void;
  now: () => number;
  /** How long a note that was being edited waits before the next try (doubles to 60 s). */
  retryMs?: number;
};

const ENDED = new Set(["done", "cancelled"]);
const DAY = 86_400_000;
const SUGGESTION = /^(widen|withdraw):([^:]+):/;

export class LedgerService {
  private readonly options: LedgerServiceOptions;
  private readonly unsubscribe: () => void;
  private readonly chains = new Map<string, Promise<void>>();
  private readonly retries = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();
  private closed = false;
  readonly since: number;
  /** Other units' sources of what the system said first (rule 14). */
  readonly systemSources: LedgerSystemSource[] = [];
  /** Later units' steps (B1 / B2). */
  readonly extraSources: LedgerExtraSource[] = [];

  constructor(options: LedgerServiceOptions) {
    this.options = options;
    this.since = options.store.since(options.now());
    this.unsubscribe = options.subscribe((event) => {
      if (event.type === "bots.changed" && event.runId && !event.ledger) this.seen(event.runId);
    });
  }

  close() {
    this.closed = true;
    this.unsubscribe();
    for (const { timer } of this.retries.values()) clearTimeout(timer);
    this.retries.clear();
  }

  /** At start: runs that ended (after `since`) while no gateway saw it get their row; notes behind are written. */
  sweep(): Promise<void> {
    for (const run of this.options.bots.runs.runs(null)) {
      if (ENDED.has(run.state) && (run.endedAt ?? 0) >= this.since) this.options.store.ended(run.id, run.workId, run.endedAt ?? run.updatedAt);
    }
    return Promise.all(this.options.store.unwritten().map((workId) => this.writeNote(workId))).then(() => undefined);
  }

  /** Every note write started so far has finished (tests). */
  async settled(): Promise<void> {
    while (true) {
      const pending = [...this.chains.values()];
      if (!pending.length) return;
      await Promise.all(pending);
      if ([...this.chains.values()].every((chain) => pending.includes(chain))) return;
    }
  }

  private seen(runId: string) {
    if (this.closed) return;
    const run = this.options.bots.runs.run(runId);
    if (!run || !ENDED.has(run.state) || (run.endedAt ?? run.updatedAt) < this.since) return;
    if (this.options.store.ended(run.id, run.workId, run.endedAt ?? run.updatedAt)) {
      void this.writeNote(run.workId);
      this.changed(run);
    }
  }

  private changed(run: Pick<WorkflowRun, "id" | "workId" | "proposalId" | "teamId">) {
    this.options.publish({ type: "bots.changed", proposalId: run.proposalId ?? null, workId: run.workId, runId: run.id, teamId: run.teamId, ledger: true });
  }

  // ── reading what is recorded ──────────────────────────────────────────────────────────────────

  private revisionOf(run: WorkflowRun): ProposalRevision | null {
    if (!run.proposalId) return null;
    return this.options.bots.revisions(run.proposalId).find((revision) => revision.hash === run.revisionHash) ?? null;
  }

  private approvalOf(run: Pick<WorkflowRun, "proposalId">): { at: number; place: CardPlace | null } | null {
    if (!run.proposalId) return null;
    const record = this.options.bots.record(run.proposalId);
    if (!record?.approvedAt) return null;
    // Re-entry approvals are counted once from the work journal at their actual decision place.
    if (record.reentry) return null;
    const card = this.options.cards.latest(`plan:${run.proposalId}`, "approve");
    if (card) return { at: card.at, place: card.place };
    const messenger = this.options.store.messengerApproval(run.proposalId);
    // The 0.5.7 approve route is PC only (a device request is refused there); the messenger's is recorded by the offers.
    return { at: record.approvedAt, place: messenger ?? "pc" };
  }

  /** Whether the project's 「지금은 어떻게」 was first written in this run's plan (asked there; later plans read it). */
  private todayAskedHere(run: WorkflowRun): boolean {
    const runs = this.options.bots.runs.runs(run.workId).filter((entry) => entry.proposalId);
    const withToday = runs
      .map((entry) => ({ entry, revision: this.revisionOf(entry), approvedAt: this.options.bots.record(entry.proposalId!)?.approvedAt ?? entry.createdAt }))
      .filter((found) => found.revision?.today !== undefined)
      .sort((a, b) => a.approvedAt - b.approvedAt || a.entry.createdAt - b.entry.createdAt);
    return withToday[0]?.entry.proposalId === run.proposalId;
  }

  private allowedOf(run: WorkflowRun, team: Team | null): number {
    if (!team?.grantId) return 0;
    const sessions = new Set(team.members.map((member) => member.sessionId).filter(Boolean));
    const from = run.createdAt, until = run.endedAt ?? this.options.now();
    let count = 0, before: number | null = null;
    for (let page = 0; page < 40; page += 1) {
      const rows = this.options.grants.auditRows({ grantId: team.grantId, limit: 500, before });
      if (!rows.length) break;
      for (const row of rows) if (row.decision === "allow" && row.at >= from && row.at <= until && sessions.has(row.sessionId)) count += 1;
      before = rows.at(-1)!.id;
      if (rows.at(-1)!.at < from || rows.length < 500) break;
    }
    return count;
  }

  private systemOf(run: WorkflowRun, team: Team | null): LedgerSystemItem[] {
    const from = run.createdAt, until = run.endedAt ?? this.options.now();
    const items: LedgerSystemItem[] = [];
    // 51a's widen / withdraw suggestions on this team's grant, as far as the person answered them (one shown and left
    // unanswered is not recorded anywhere: said in the report).
    if (team?.grantId) {
      for (const decision of this.options.store.cardDecisions(from, until)) {
        const found = SUGGESTION.exec(decision.cardId);
        if (!found || found[2] !== team.grantId) continue;
        items.push({ kind: found[1] === "widen" ? "widen_suggestion" : "withdraw_suggestion", at: decision.at, answered: true, label: found[1] === "widen" ? "범위에 넣을까요" : "거둘까요" });
      }
    }
    for (const source of this.systemSources) {
      try { items.push(...source({ workId: run.workId, runId: run.id, from, until })); } catch { /* a source's failure counts nothing */ }
    }
    return items;
  }

  private outsideOf(run: WorkflowRun): LedgerOutside {
    const row = this.options.store.get(run.id);
    return { state: LedgerStore.outsideState(row, this.options.now(), OUTSIDE_ROW_DAYS), line: row?.line ?? null, at: row?.answeredAt ?? null, place: row?.place ?? null };
  }

  private ledgerOf(run: WorkflowRun): PersonLedger {
    const team = this.options.team(run.teamId);
    const startHash = run.amendments?.[0]?.from ?? run.revisionHash;
    const candidates = [team?.proposalId, run.proposalId, ...(run.amendments ?? []).map((amendment) => amendment.proposalId)];
    const initial = candidates.flatMap((id) => id ? this.options.bots.revisions(id).filter((entry) => entry.hash === startHash).map((revision) => ({ id, revision })) : [])[0];
    const earlier = this.options.bots.runs.runs(run.workId).some((other) =>
      other.id !== run.id && other.teamId === run.teamId && (other.createdAt < run.createdAt || other.createdAt === run.createdAt && other.id < run.id)
      && (other.amendments?.[0]?.from ?? other.revisionHash) === startHash);
    const countSetup = !earlier && !(initial && this.options.bots.record(initial.id)?.reentry);
    const extra = this.extraSources.flatMap((source) => { try { return source(run); } catch { return []; } });
    const journal = this.options.bots.runs.runJournal(run.id);
    const system = this.systemOf(run, team);
    if (!journal.some((entry) => entry.action === "shorten_offer")) {
      const earlier = this.options.store.earlierShorten(run.id);
      if (earlier !== null) system.push({ kind: "shorten_offer", at: earlier, answered: false, label: "다음에는 더 짧게 · 제안" });
    }
    const received = team?.proposalId && this.options.store.receivedTeam(team.proposalId);
    const localCreator = team?.proposalId && this.options.bots.record(team.proposalId)?.creatorSessionId;
    const ledger = personLedger({
      run, journal, profileRole: received ? "recipient" : localCreator ? "creator" : null, revision: initial?.revision ?? this.revisionOf(run),
      approval: countSetup && initial ? this.approvalOf({ proposalId: initial.id }) : null, countSetup,
      todayAskedHere: this.todayAskedHere(run), allowed: this.allowedOf(run, team), system, extra, outside: this.outsideOf(run),
    });
    const loops = this.options.grants.permissionLoops?.(run.id).flatMap(({ stepId, ...facts }) => {
      const step = run.steps.find(step => step.id === stepId);
      return step ? [{ stepSeq: step.seq, ...facts }] : [];
    });
    return { ...ledger, permissionLoops: loops?.length ? loops : null };
  }

  // ── what the routes answer ─────────────────────────────────────────────────────────────────────

  runLedger(runId: string): PersonLedger {
    const run = this.options.bots.runs.run(runId);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    return this.ledgerOf(run);
  }

  workLedger(workId: string, last = LEDGER_LAST_RUNS): WorkLedger {
    if (!this.options.works().has(workId)) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    const facts: LedgerRunFacts[] = this.options.bots.runs.runs(workId).map((run) => ({ run, ledger: this.ledgerOf(run), revision: this.revisionOf(run) }));
    const groups = new Map<string, LedgerRunFacts[]>();
    for (const entry of facts) groups.set(planKey(entry.run), [...(groups.get(planKey(entry.run)) ?? []), entry]);
    const projectDecisions = this.options.bots.runs.journal(workId).filter((entry) => entry.runId === null && readEntry(entry).e === "amend_approval")
      .map(({ id, title, decision, at, place }) => ({ id, title, decision, at, place }));
    return { ...(projectDecisions.length ? { projectDecisions } : {}), version: LEDGER_VERSION, workId, runs: facts.map((entry) => entry.ledger), plans: [...groups.values()].map((group) => planFacts(group, last)) };
  }

  /** The quiet rows still offered (newest first): asked once per ended run, gone once answered or after OUTSIDE_ROW_DAYS. */
  outsideRows(): LedgerOutsideRow[] {
    const now = this.options.now();
    return this.options.store.open(now - OUTSIDE_ROW_DAYS * DAY).flatMap((row) => {
      const run = this.options.bots.runs.run(row.runId);
      return run ? [{ runId: run.id, workId: run.workId, title: run.title, endedAt: row.endedAt, question: OUTSIDE_QUESTION, choices: OUTSIDE_CHOICES, until: row.endedAt + OUTSIDE_ROW_DAYS * DAY }] : [];
    });
  }

  /** The answer to the outside row, once. 「건너뛰기」 is recorded as skipped (unknown), never as none. */
  answerOutside(place: CardPlace, runId: string, input: Record<string, unknown>): PersonLedger {
    const run = this.options.bots.runs.run(runId);
    if (!run) throw new HttpError(404, "run_missing", "일감을 찾지 못했습니다.");
    const answer = input.answer;
    if (answer !== "none" && answer !== "some" && answer !== "skip") throw new HttpError(400, "outside_answer", "없음(none), 있음(some), 건너뛰기(skip) 중 하나를 골라 주세요.");
    const line = typeof input.line === "string" ? input.line.replace(/\s+/g, " ").trim().slice(0, OUTSIDE_LINE_MAX) : "";
    const row = this.options.store.get(runId);
    if (!row) throw new HttpError(409, "outside_not_asked", "끝난 일감에만 묻습니다.");
    const state = LedgerStore.outsideState(row, this.options.now(), OUTSIDE_ROW_DAYS);
    if (state === "expired") throw new HttpError(409, "outside_expired", "물은 지 오래되어 이 줄은 닫혔습니다. 장부에는 「모름」으로 남습니다.");
    if (state !== "open") throw new HttpError(409, "outside_answered", "이미 답한 일감입니다. 다시 묻지 않습니다.");
    if (!this.options.store.answer(runId, answer === "skip" ? "skipped" : answer, answer === "some" && line ? line : null, this.options.now(), place)) throw new HttpError(409, "outside_answered", "이미 답한 일감입니다. 다시 묻지 않습니다.");
    void this.writeNote(run.workId);
    this.changed(run);
    return this.ledgerOf(run);
  }

  // ── the note ─────────────────────────────────────────────────────────────────────────────────

  /** The project note's 「## 사람의 장부」 made again from the records (one write at a time per project). */
  writeNote(workId: string): Promise<void> {
    const before = this.chains.get(workId) ?? Promise.resolve();
    const next = before.then(() => this.writeNow(workId)).catch(() => undefined);
    this.chains.set(workId, next);
    void next.then(() => { if (this.chains.get(workId) === next) this.chains.delete(workId); });
    return next;
  }

  private later(workId: string) {
    if (this.closed) return;
    const previous = this.retries.get(workId);
    if (previous) clearTimeout(previous.timer);
    const delay = Math.min(previous ? previous.delay * 2 : this.options.retryMs ?? 5_000, 60_000);
    const timer = setTimeout(() => { this.retries.delete(workId); void this.writeNote(workId); }, delay);
    timer.unref?.();
    this.retries.set(workId, { timer, delay });
  }

  private writeNow(workId: string) {
    if (this.closed) return;
    const rows = this.options.store.forWork(workId);
    if (!rows.length) return;
    const work = this.options.works().get(workId);
    if (!work) return;
    const ledgers = rows.flatMap((row) => { const run = this.options.bots.runs.run(row.runId); return run ? [this.ledgerOf(run)] : []; });
    try {
      const note = this.options.notes.read(work);
      if (note.problem) { this.options.store.setWritten(workId, false, `프로젝트 노트를 읽지 못해 사람의 장부를 넣지 못했습니다: ${note.problem}`); return; }
      const place = placeLedger(note.source ?? "", ledgers);
      if (place.kind === "foreign") { this.options.store.setWritten(workId, true, FOREIGN_LEDGER); return; }
      if (place.kind === "write") {
        this.options.notes.write(workId, "사람의 장부", (text) => { const now = placeLedger(text, ledgers); return now.kind === "write" ? now.span : null; }, note.exists ? note.revision : null);
      }
      this.options.store.setWritten(workId, true, null);
      const timer = this.retries.get(workId);
      if (timer) { clearTimeout(timer.timer); this.retries.delete(workId); }
    } catch (error) {
      if (error instanceof HttpError && (error.code === "note_changed" || error.code === "editor_busy")) { this.later(workId); return; }
      this.options.store.setWritten(workId, false, `사람의 장부를 노트에 넣지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
