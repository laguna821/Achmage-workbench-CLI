import {
  memberAccess, CARD_CHANGED, CARD_PLACE_LABEL, STOP_KINDS, WITHDRAW_AFTER_DAYS, isNoTeam,
  type ApprovalGrant, type Case, type CardDecideInput, type CardDecision, type CardPassage, type CardPlace, type CardsList, type GrantDraft, type MemoryCandidate,
  type OutwardHandoff, type PermissionRequest, type PersonCard, type ProposalRevision, type ProposalView, type RunView, type StopKind, type Team, type WorkbenchEvent, type Work,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { caseCard, memoryCard, planCard, reframeOffered, runCards, widenCard, withdrawCard } from "./card-build.ts";
import type { CardStore } from "./card-store.ts";
import { widenFindings, withdrawFindings, type AuditRow, type WithdrawField } from "./card-suggest.ts";
import type { RunService } from "./run-service.ts";

// One list for every surface and ONE function that decides (0.5.8 unit 51a; plan § 4 rule 16, § 5.10 M1, HC-22/23).
// `list()` makes every open card and passage from state now (card-build.ts: by rule, no model). `decideFrom(place, …)` is
// the only way a card is answered — the PC route, a paired phone's route and the messenger adapters all call it, with the
// place written by the caller's own route or adapter, never read from a body. The decision is bound to the revision the
// person saw (a stale one: 409 CARD_CHANGED); the same revision decided twice answers the first result. Each choice goes
// through the SAME function the 0.5.7 route of that action uses (runs.answer, approve, cases.snooze, …).

/** The proposals unit's calls (bots/service.ts, provision-service.ts), handed in by gateway.ts. */
export type CardProposals = {
  open(): { id: string; workId: string | null; snoozedUntil: number | null; state: string }[];
  current(id: string): { revision: ProposalRevision; number: number } | null;
  view(id: string): Promise<ProposalView>;
  teamCreationBlocker?(id: string, workId: string | null, revision: ProposalRevision): string | null;
  /** 승인 exactly as the approve route does it (precheck, approve bound to the hash, the provisioning started). */
  approve(id: string, hash: string, proceed: boolean, localAccess?: boolean): Promise<string>;
  /** 0.5.8 51g: 「이대로 받기」 for a no-team answer, as its route does it (`acceptNoTeam`, bound to the hash); one line. */
  accept?: (id: string, hash: string, proceed: boolean) => Promise<string> | string;
  snooze(id: string): void;
  decline(id: string): void;
};

/** Cases (bots/case-service.ts) and, when the offers unit is there, 프로젝트로 through its propose. */
export type CardCases = {
  open(): Case[];
  expertName(id: string): string | null;
  snooze(caseId: string, until: number): void;
  dismiss(caseId: string): void;
  propose?: (caseId: string) => Promise<string>;
};

/** Experts' memory candidates (bots/experts.ts, the experts unit's): read and the two batch choices. */
export type CardMemory = {
  waiting(): { expertId: string; name: string; candidates: MemoryCandidate[] }[];
  takeAll(expertId: string): void;
  drop(expertId: string, candidateId: string): void;
};

/** The approval broker's part (bots/grant-broker.ts). */
export type CardGrants = {
  list(): ApprovalGrant[];
  revisions(grantId: string): { revision: number; draft: GrantDraft; at: number }[];
  auditSince(grantId: string, since: number): AuditRow[];
  additionFor(grantId: string, sessionId: string, request: PermissionRequest): { ok: true } | { ok: false; why: string; covered?: boolean };
  addFromRecord(grantId: string, sessionId: string, request: PermissionRequest, place: string): { added: boolean; why: string | null };
  withdrawLine(grantId: string, field: WithdrawField, entry: string, place: string): unknown;
};

export type CardServiceOptions = {
  store: CardStore;
  runs: RunService;
  team: (teamId: string) => Team | null;
  works: () => ReadonlyMap<string, Work>;
  scrub: (text: string) => string;
  publish: (event: WorkbenchEvent) => void;
  proposals?: CardProposals | null;
  cases?: CardCases | null;
  memory?: CardMemory | null;
  grants?: CardGrants | null;
  /** Every request of a held turn (the broker's hold), by the run's hold id. */
  heldRequests?: (holdId: string) => PermissionRequest[] | null;
  /** A project document by path (its name and revision) for a card's basis. */
  documentAt?: (workId: string, path: string) => { name: string; revision: number } | null;
  /**
   * Rule 14 (another unit's number): whether one more system-initiated card of this kind may be shown now. Default:
   * admit. Cards a team waits on are never subject to it.
   */
  admit?: (kind: StopKind) => boolean;
  now?: () => number;
  /**
   * 0.5.8 51g: how often the gateway looks at the list by itself (ms; 0 / absent: never — tests call `look()`). A plan
   * card's revision also moves with what is around the plan (readiness: an engine login, a free slot) without any event;
   * a look that sees it publishes `bots.changed` so 지금 and the messenger copy update before a person presses.
   */
  lookEveryMs?: number;
  /**
   * 0.5.8 51g: 「질문을 바꾼다」 — the creator called back for a run's step (entrance `reframe`, as POST /api/bots/creators
   * does it); answers one line that says where the creator's conversation is.
   */
  reframe?: (runId: string, stepId: string, place: CardPlace) => Promise<string>;
  /** 0.6.4 E3: the access of the team a plan made, changed from a place (provisions `setLocalAccess`); null while no active team. */
  teamAccess?: (proposalId: string, local: boolean) => Promise<Team | null>;
  /** 0.5.8 53b: members' drafts of what goes outside (bots/outward-service.ts): their cards and the choices on them. */
  outward?: CardOutward | null;
  /** 0.5.8 55a: amended plans (bots/amend-service.ts): the approval, the in-flight choice, 「더 짧게」. */
  amend?: CardAmend | null;
};

/** 0.5.8 55a: the amend service's part — its re-entry proposals are its cards (never a 0.5.7 plan card). */
export type CardAmend = {
  owns(proposalId: string): boolean;
  cards(): PersonCard[];
  decide(card: PersonCard, choiceId: string, place: CardPlace): Promise<string>;
  startFrom(place: CardPlace, runId: string, line: string, how?: "messenger" | "screen"): Promise<{ line: string }>;
};

/** 0.5.8 53b: the outward service's part. */
export type CardOutward = {
  cards(): PersonCard[];
  decide(card: PersonCard, choiceId: string, text: string, place: CardPlace): Promise<string>;
  handoff(draftId: string, revision: number): OutwardHandoff;
};

const DAY = 86_400_000;

/** 0.6.4 E3: the line under an approval made away from the PC — which access the team started with, and where it changes. */
export const TEAM_ACCESS_LABEL = { local: "팀원 전체 접근", plan: "작전지도 범위" } as const;
/** The access with its particle: 「팀원 전체 접근으로」, 「작전지도 범위로」. */
export const teamAccessTo = (local: boolean) => (local ? `${TEAM_ACCESS_LABEL.local}으로` : `${TEAM_ACCESS_LABEL.plan}로`);
export function teamAccessLine(local: boolean): string {
  return `접근 방식: ${teamAccessTo(local)} 시작했습니다. PC나 여기서 바꿀 수 있습니다.`;
}

export class CardService {
  private readonly options: CardServiceOptions;
  private chain: Promise<unknown> = Promise.resolve();
  /** scripts/stops-check.ts only (main.ts sets it with WORKBENCH_CARDS_RIG=1): the rig route may name a messenger place. */
  rigPlaces = false;
  /** Rule 14's callback; settable later by the unit that owns the attention number. */
  admit: (kind: StopKind) => boolean;
  /** 51g: each listed plan card's last revision, with the plan revision (hash) it showed. */
  private planSeen = new Map<string, { hash: string; revision: string }>();
  private readonly looker: ReturnType<typeof setInterval> | null;

  constructor(options: CardServiceOptions) {
    this.options = options;
    this.admit = options.admit ?? (() => true);
    const every = options.lookEveryMs ?? 0;
    this.looker = every > 0 ? setInterval(() => { void this.look().catch(() => undefined); }, every) : null;
    this.looker?.unref?.();
  }

  /** 51g: list now (a plan card whose revision moved with readiness publishes `bots.changed` from `list`). */
  async look(): Promise<void> { await this.list(); }

  close() { if (this.looker) clearInterval(this.looker); }

  private now() { return this.options.now?.() ?? Date.now(); }

  set proposals(value: CardProposals | null) { this.options.proposals = value; }
  set cases(value: CardCases | null) { this.options.cases = value; }
  set memory(value: CardMemory | null) { this.options.memory = value; }
  set grants(value: CardGrants | null) { this.options.grants = value; }
  set outward(value: CardOutward | null) { this.options.outward = value; }
  set amend(value: CardAmend | null) { this.options.amend = value; }
  set heldRequests(value: ((holdId: string) => PermissionRequest[] | null) | undefined) { this.options.heldRequests = value; }

  // ── the list ──────────────────────────────────────────────────────────────────────────────

  /** Every open card and passage now, cards that wait longest first. */
  async list(): Promise<CardsList> {
    const cards: PersonCard[] = [];
    const passages: CardPassage[] = [];
    const scrub = this.options.scrub;
    const works = this.options.works();
    for (const run of this.options.runs.runs().filter((entry) => entry.state !== "done" && entry.state !== "cancelled")) {
      const team = this.options.team(run.teamId);
      const made = runCards({
        run, work: works.get(run.workId)?.title ?? null, folder: works.get(run.workId)?.cwd ?? null, scrub,
        memberLocalAccess: id => team?.localAccess === true && team.members.some(member => member.id === id && memberAccess(member) === "inherit"),
        canRetryHold: this.options.runs.hooks.canRetryHold,
        additionProblem: (grantId, sessionId, request) => {
          const result = this.options.grants?.additionFor(grantId, sessionId, request);
          return result && !result.ok ? result.why : null;
        },
        member: (memberId) => team?.members.find((member) => member.id === memberId)?.name ?? null,
        ...(this.options.heldRequests ? { heldRequests: this.options.heldRequests } : {}),
        ...(this.options.documentAt ? { document: (path: string) => this.options.documentAt!(run.workId, path) } : {}),
      });
      cards.push(...made.cards);
      passages.push(...made.passages);
    }
    const now = this.now();
    const proposals = this.options.proposals;
    const seen = new Map<string, { hash: string; revision: string }>();
    const moved: PersonCard[] = [];
    if (proposals) {
      for (const record of proposals.open()) {
        if (record.snoozedUntil && record.snoozedUntil > now) continue;
        // 0.5.8 55a: a re-entry's revision is the amend unit's card (its approval applies it to the running team).
        if (this.options.amend?.owns(record.id)) continue;
        const current = proposals.current(record.id);
        if (!current) continue;
        const { revision } = current;
        // 51g: a no-team answer (없애기 · 도구 하나) has no roles or steps and is a card too, taken with 「이대로 받기」.
        const noTeam = revision.kind !== "new_expert" && isNoTeam(revision);
        if (!noTeam && proposals.teamCreationBlocker?.(record.id, record.workId, revision)) continue;
        if (noTeam ? !proposals.accept : revision.kind === "new_expert" ? !revision.expert?.missions.length : !revision.roles.length || !revision.steps.length) continue;
        const view = await proposals.view(record.id);
        if (!view.plan) continue;
        const card = planCard({ proposalId: record.id, workId: record.workId, work: record.workId ? works.get(record.workId)?.title ?? null : null, number: current.number, revision, localAccessChoice: Boolean(view.proposal?.creatorSessionId), plan: view.plan, readiness: view.readiness, at: revision.at, scrub });
        cards.push(card);
        // 51g: the same plan revision, another card revision → what is around it (readiness) moved, with no event of its own.
        const before = this.planSeen.get(card.id);
        if (before && before.hash === revision.hash && before.revision !== card.revision) moved.push(card);
        seen.set(card.id, { hash: revision.hash, revision: card.revision });
      }
    }
    this.planSeen = seen;
    for (const card of moved) this.options.publish({ type: "bots.changed", proposalId: card.subject.proposalId ?? null, workId: card.subject.workId, cards: true });
    const cases = this.options.cases;
    if (cases) {
      for (const entry of cases.open()) {
        if (entry.state !== "open" && entry.state !== "offered") continue;
        if (entry.snoozedUntil && entry.snoozedUntil > now) continue;
        if (entry.proposalId) continue; // 프로젝트로 already pressed: its plan's card is the one that waits.
        cards.push(caseCard({ entry, experts: (id) => cases.expertName(id), canPropose: Boolean(cases.propose), at: entry.updatedAt, scrub }));
      }
    }
    for (const expert of this.options.memory?.waiting() ?? []) {
      if (!expert.candidates.some((candidate) => candidate.state === "offered")) continue;
      cards.push(memoryCard({ expertId: expert.expertId, expert: expert.name, candidates: expert.candidates, scrub }));
    }
    // 53b: a draft a step waits on (the person reads it and sends it themselves, or not).
    cards.push(...(this.options.outward?.cards() ?? []));
    // 55a: amended plans (approval, in-flight choice) and 「더 짧게」 (system-initiated: rule 14's number decides).
    cards.push(...(this.options.amend?.cards() ?? []).filter((card) => !card.systemInitiated || this.admit(card.kind)));
    cards.push(...this.suggestions(now).filter((card) => this.admit(card.kind)));
    cards.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    passages.sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
    for (const card of cards) if (!STOP_KINDS[card.kind]) throw new Error(`stop kind not in the registry: ${card.kind}`);
    // 51b: the last day's decisions, so a card decided elsewhere settles on every screen that still shows it.
    return { cards, passages, at: now, decided: this.options.store.recent(50).filter((decision) => now - decision.at < DAY) };
  }

  /** Widen / withdraw suggestions by the record (system-initiated; nothing changes until pressed). */
  private suggestions(now: number): PersonCard[] {
    const grants = this.options.grants;
    if (!grants) return [];
    const out: PersonCard[] = [];
    const works = this.options.works();
    for (const grant of grants.list()) {
      if (grant.state !== "active" || grant.approvedRevisionHash === "read-only:v1") continue;
      const rows = grants.auditSince(grant.id, now - WITHDRAW_AFTER_DAYS * DAY);
      const work = works.get(grant.workId)?.title ?? null;
      for (const found of widenFindings(rows, (key) => this.decidedAt(`widen:${grant.id}:${key}`))) {
        if (!grants.additionFor(grant.id, found.sessionId, found.request).ok) continue;
        out.push(widenCard({ grantId: grant.id, key: found.key, work, workId: grant.workId, request: found.request, records: found.records, scrub: this.options.scrub, folder: works.get(grant.workId)?.cwd ?? null }));
      }
      for (const found of withdrawFindings(grant, grants.revisions(grant.id), rows, now, (key) => this.options.store.latest(`withdraw:${grant.id}:${key}`, "keep")?.at ?? null)) {
        out.push(withdrawCard({ grantId: grant.id, key: found.key, work, workId: grant.workId, field: found.field, entry: found.entry, since: found.since, lastUsed: found.lastUsed, days: found.days, scrub: this.options.scrub, folder: works.get(grant.workId)?.cwd ?? null }));
      }
    }
    return out;
  }

  /** The person's last answer to a widen suggestion (그대로 두기 or 범위에 넣기): only holds after it count again. */
  private decidedAt(cardId: string): number | null {
    const at = Math.max(this.options.store.latest(cardId, "keep")?.at ?? -1, this.options.store.latest(cardId, "add")?.at ?? -1);
    return at < 0 ? null : at;
  }

  // ── deciding ──────────────────────────────────────────────────────────────────────────────

  /**
   * THE function every surface decides through. `place` is the caller's own (the PC route: "pc"; a paired phone's
   * route: "phone"; the messenger adapters: "telegram" / "slack"). Every choice may be decided from every place (rule 16);
   * the fixed deny list is not a card and cannot be answered here.
   */
  decideFrom(place: CardPlace, cardId: string, input: CardDecideInput | Record<string, unknown>): Promise<CardDecision> {
    const next = this.chain.then(() => this.decideNow(place, cardId, input), () => this.decideNow(place, cardId, input));
    this.chain = next.catch(() => undefined);
    return next;
  }

  recordTeamReview(item: PersonCard): CardDecision {
    return this.options.store.add({ cardId: item.id, revision: item.revision, choiceId: "approve", place: "pc", at: this.now(), line: "PC에서 작전지도 최종 구성을 확인하고 시작했습니다." });
  }

  private async decideNow(place: CardPlace, cardId: string, raw: CardDecideInput | Record<string, unknown>): Promise<CardDecision> {
    const choiceId = typeof raw.choiceId === "string" ? raw.choiceId : "";
    const revision = typeof raw.revision === "string" ? raw.revision : "";
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (!choiceId || !revision) throw new HttpError(400, "card_input", "무엇을 골랐는지(choiceId)와 본 판(revision)이 필요합니다.");
    if (!(place in CARD_PLACE_LABEL)) throw new HttpError(400, "card_place", "어디서 정했는지 알 수 없습니다.");
    const before = this.options.store.find(cardId, revision);
    if (before) return { ...before, again: true };
    const now = await this.list();
    const item = now.cards.find((card) => card.id === cardId) ?? now.passages.find((entry) => entry.id === cardId) ?? null;
    if (!item || item.revision !== revision) throw new HttpError(409, "card_changed", CARD_CHANGED);
    const offered = "choices" in item ? item.choices : item.actions;
    const choice = offered.find((entry) => entry.id === choiceId);
    if (!choice) throw new HttpError(400, "card_choice", "이 카드에서 고를 수 없는 것입니다.");
    if (choice.text && choiceId === "answer" && !text) throw new HttpError(400, "card_text", "답을 적어 주세요.");
    if (item.kind === "outward" && choiceId === "rewrite" && !text) throw new HttpError(400, "card_text", "팀원에게 보낼 한 줄을 적어 주세요.");
    // 0.6.4 E3: the team's access is chosen from every place (the owner's rule of 2026-12-03: the phone commands as the PC).
    // The PC's screen sends its choice; a messenger or the phone's card says nothing, and gets the plan's own choice when
    // it has one, else the default of a team on the person's own PC (팀원 전체 접근, as the PC's start sheet).
    const ownerTeam = item.kind === "plan_approval" && choiceId === "approve" && item.subject.localAccessChoice === true;
    if (raw.localAccess === true && !ownerTeam) throw new HttpError(403, "team_access", "이 작전지도는 팀 접근 방식을 고르지 않습니다(건네받은 팀이나 전문가는 작전지도 범위로 시작합니다).");
    const localAccess = ownerTeam ? (typeof raw.localAccess === "boolean" ? raw.localAccess : place === "pc" ? false : this.planAccess(item.subject.proposalId ?? null) ?? true) : false;
    const line = await this.perform(item, choiceId, text, place, localAccess);
    const decision = this.options.store.add({ cardId, revision, choiceId, place, at: this.now(), line: this.options.scrub(line) });
    this.options.publish({ type: "bots.changed", proposalId: item.subject.proposalId ?? null, workId: item.subject.workId, runId: item.subject.runId ?? null, caseId: item.subject.caseId ?? null, cards: true });
    return decision;
  }

  /** The access a plan revision chose itself (the PC's 팀 구성 검토 wrote it into the revision), or null when it chose none. */
  private planAccess(proposalId: string | null): boolean | null {
    const revision = proposalId ? this.options.proposals?.current(proposalId)?.revision : null;
    return revision && revision.by.kind === "person" && revision.startReview ? revision.startReview.localAccess : null;
  }

  /** The choice done through the function the 0.5.7 route of that action uses; answers one line of what happened. */
  private async perform(item: PersonCard | CardPassage, choiceId: string, text: string, place: CardPlace, localAccess: boolean): Promise<string> {
    const runs = this.options.runs;
    const { runId, stepId } = item.subject;
    const where = `${CARD_PLACE_LABEL[place]}에서`;
    const label = ("choices" in item ? item.choices : item.actions).find((entry) => entry.id === choiceId)!.label;
    const step = async (work: (runId: string, stepId: string) => Promise<RunView>) => { if (!runId || !stepId) throw new HttpError(409, "card_changed", CARD_CHANGED); await work(runId, stepId); };
    switch (item.kind) {
      case "hold":
        await step((r, s) => runs.answer(r, s, { choice: label }, place));
        return `${where} 「${label}」을 골랐습니다.`;
      case "limit_budget": case "limit_repeat": case "usage_wait":
        await step((r, s) => runs.answer(r, s, { choice: choiceId === "end" ? "여기까지" : "이어서 하기" }, place));
        return `${where} 「${choiceId === "end" ? "여기까지" : "이어서 하기"}」를 골랐습니다.`;
      case "question":
        if (choiceId.startsWith("pick:")) await step((r, s) => runs.answer(r, s, { choice: Number(choiceId.slice(5)) }, place));
        else await step((r, s) => runs.answer(r, s, { answer: text }, place));
        return `${where} 답했습니다.`;
      case "needs_check": case "step_failed":
        if (choiceId === "check") await step((r, s) => runs.checkTurn(r, s, place));
        else if (choiceId === "retry") await step((r, s) => runs.retry(r, s, place));
        else await step((r, s) => runs.skip(r, s, place));
        return `${where} 「${label}」을 골랐습니다.`;
      case "run_end":
        if (!runId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        await runs.end(runId, place);
        return `${where} 일감을 끝냈습니다.`;
      case "waiting_tool":
        await step((r, s) => runs.retry(r, s, place));
        return `${where} 도구 다시 시도를 선택했습니다.`;
      case "waiting_external":
        await step((r, s) => runs.arrived(r, s, text ? { note: text } : {}, place));
        return `${where} 회신이 왔다고 알렸습니다.`;
      case "paused":
        if (!runId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        await runs.resumeRun(runId, place);
        return `${where} 일감을 이어 갑니다.`;
      case "answered_again":
        return `${where} 확인했습니다.`;
      case "plan_approval": {
        const proposals = this.options.proposals;
        const proposalId = item.subject.proposalId;
        if (!proposals || !proposalId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        const current = proposals.current(proposalId);
        if (!current) throw new HttpError(409, "card_changed", CARD_CHANGED);
        if (choiceId === "approve") {
          const open = current.revision.openQuestions.some((question) => !question.answer);
          const made = await proposals.approve(proposalId, current.revision.hash, open, localAccess);
          // 0.6.4 E3: away from the PC the reply says which access the team started with, and where it is changed.
          if (place !== "pc" && "subject" in item && item.subject.localAccessChoice) return `${where} 승인했습니다. ${made}\n${teamAccessLine(this.planAccess(proposalId) ?? localAccess)}`;
          return `${where} 승인했습니다. ${made}${localAccess ? " 팀원 전체 접근을 선택했습니다." : ""}`;
        }
        if (choiceId === "accept") {
          if (!proposals.accept) throw new HttpError(409, "card_changed", CARD_CHANGED);
          const open = current.revision.openQuestions.some((question) => !question.answer);
          return `${where} 이대로 받았습니다. ${await proposals.accept(proposalId, current.revision.hash, open)}`;
        }
        if (choiceId === "snooze") { proposals.snooze(proposalId); return `${where} 나중에로 미뤘습니다.`; }
        proposals.decline(proposalId);
        return `${where} 하지 않기로 했습니다.`;
      }
      case "case": {
        const cases = this.options.cases;
        const caseId = item.subject.caseId;
        if (!cases || !caseId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        if (choiceId === "propose") { if (!cases.propose) throw new HttpError(501, "propose_off", "프로젝트로 만드는 길이 이 게이트웨이에 없습니다."); return `${where} 프로젝트로 보냈습니다. ${await cases.propose(caseId)}`; }
        if (choiceId === "snooze") { cases.snooze(caseId, this.now() + DAY); return `${where} 내일까지 미뤘습니다.`; }
        cases.dismiss(caseId);
        return `${where} 넘겼습니다.`;
      }
      case "memory": {
        const memory = this.options.memory;
        const expertId = item.subject.expertId;
        if (!memory || !expertId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        if (choiceId === "take_all") { memory.takeAll(expertId); return `${where} 기억 후보를 모두 반영했습니다.`; }
        const waiting = memory.waiting().find((entry) => entry.expertId === expertId)?.candidates.filter((candidate) => candidate.state === "offered") ?? [];
        for (const candidate of waiting) memory.drop(expertId, candidate.id);
        return `${where} 기억 후보 ${waiting.length}개를 버렸습니다.`;
      }
      case "widen_suggestion": {
        if (choiceId === "keep") return `${where} 그대로 두었습니다.`;
        const grants = this.options.grants;
        const grantId = item.subject.grantId;
        if (!grants || !grantId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        const rows = grants.auditSince(grantId, this.now() - WITHDRAW_AFTER_DAYS * DAY);
        const found = widenFindings(rows, (key) => this.decidedAt(`widen:${grantId}:${key}`)).find((entry) => item.id === `widen:${grantId}:${entry.key}`);
        if (!found) throw new HttpError(409, "card_changed", CARD_CHANGED);
        const done = grants.addFromRecord(grantId, found.sessionId, found.request, CARD_PLACE_LABEL[place]);
        return done.added ? `${where} 범위에 넣었습니다(허락 범위의 새 판).` : `${where} 범위에 넣지 못했습니다: ${done.why ?? ""}`;
      }
      case "amend_approval": case "amend_inflight": case "shorten_suggestion": {
        const amend = this.options.amend;
        if (!amend || !("choices" in item)) throw new HttpError(409, "card_changed", CARD_CHANGED);
        return amend.decide(item, choiceId, place);
      }
      case "outward": {
        const outward = this.options.outward;
        if (!outward || !("choices" in item)) throw new HttpError(409, "card_changed", CARD_CHANGED);
        return outward.decide(item, choiceId, text, place);
      }
      case "withdraw_suggestion": {
        if (choiceId === "keep") return `${where} 그대로 두었습니다.`;
        const grants = this.options.grants;
        const grantId = item.subject.grantId;
        if (!grants || !grantId) throw new HttpError(409, "card_changed", CARD_CHANGED);
        const grant = grants.list().find((entry) => entry.id === grantId);
        if (!grant) throw new HttpError(409, "card_changed", CARD_CHANGED);
        const found = withdrawFindings(grant, grants.revisions(grantId), grants.auditSince(grantId, this.now() - WITHDRAW_AFTER_DAYS * DAY), this.now(), () => null).find((entry) => item.id === `withdraw:${grantId}:${entry.key}`);
        if (!found) throw new HttpError(409, "card_changed", CARD_CHANGED);
        grants.withdrawLine(grantId, found.field, found.entry, CARD_PLACE_LABEL[place]);
        return `${where} 「${found.entry}」를 거두었습니다(허락 범위의 새 판).`;
      }
    }
  }

  /**
   * 51g: 「질문을 바꾼다」 from a place (rule 16: what the PC offers, the messenger offers). Only on a card that offers it
   * NOW (the repeat guard, a step failed three times); the card is not decided — it keeps waiting with its choices.
   */
  /** Whether 「질문을 바꾼다」 can be done through this service (the gateway handed `reframe`). */
  get reframes(): boolean { return Boolean(this.options.reframe); }

  /** 0.6.4 E3: 「팀원 전체 접근으로 / 작전지도 범위로 바꾸기」 under an approval made away from the PC. */
  async teamAccessFrom(place: CardPlace, proposalId: string, local: boolean): Promise<string> {
    if (!this.options.teamAccess) throw new HttpError(501, "team_access_off", "이 게이트웨이에서는 팀 접근 방식을 바꿀 수 없습니다.");
    const team = await this.options.teamAccess(proposalId, local);
    if (!team) return "아직 팀을 만드는 중입니다. 잠시 뒤 다시 눌러 주세요.";
    return `${CARD_PLACE_LABEL[place]}에서 접근 방식을 ${teamAccessTo(local)} 바꿨습니다.`;
  }

  /** 0.5.8 55a: whether 「남은 계획 고치기: …」 can be started through this service (the gateway handed the amend unit). */
  get amends(): boolean { return Boolean(this.options.amend); }

  /** 0.5.8 55a: 「남은 계획 고치기: …」 from a place (a messenger's run 줄기, the phone's text box): the creator called back. */
  async amendFrom(place: CardPlace, runId: string, line: string): Promise<string> {
    if (!this.options.amend) throw new HttpError(501, "amend_off", "크리에이터를 다시 부르는 길이 이 게이트웨이에 없습니다. PC에서 해 주세요.");
    return (await this.options.amend.startFrom(place, runId, line, "screen")).line;
  }

  async reframeFrom(place: CardPlace, cardId: string): Promise<string> {
    const card = (await this.list()).cards.find((entry) => entry.id === cardId) ?? null;
    if (!card || !reframeOffered(card)) throw new HttpError(409, "card_changed", CARD_CHANGED);
    if (!this.options.reframe) throw new HttpError(501, "reframe_off", "크리에이터를 다시 부르는 길이 이 게이트웨이에 없습니다. PC에서 해 주세요.");
    return this.options.reframe(card.subject.runId!, card.subject.stepId!, place);
  }

  /** 53b: the hand-off of a draft the person chose to send (PC keys). */
  handoff(draftId: string, revision: number): OutwardHandoff {
    if (!this.options.outward) throw new HttpError(404, "outward_missing", "넘겨받은 초안이 없습니다.");
    return this.options.outward.handoff(draftId, revision);
  }

  // ── pause / resume (B5): the messenger unit's 「멈춰」 / 「이어」 ─────────────────────────────

  /** 멈춤 from a place (the route or the messenger adapter writes the place). */
  pauseFrom(place: CardPlace, runId: string): Promise<RunView> { return this.options.runs.pause(runId, place).then((view) => { this.changed(view); return view; }); }

  /** 이어 가기 from a place. */
  resumeFrom(place: CardPlace, runId: string): Promise<RunView> { return this.options.runs.resumeRun(runId, place).then((view) => { this.changed(view); return view; }); }

  private changed(view: RunView) {
    this.options.publish({ type: "bots.changed", proposalId: view.run.proposalId, workId: view.run.workId, runId: view.run.id, paused: Boolean(view.run.paused), cards: true });
  }
}
