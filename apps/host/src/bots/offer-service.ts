import { randomUUID } from "node:crypto";
import type {
  CaseAcceptance, CreateSessionRequest, Expert, OfferMessage, ProjectProposal, ProposalOffer, ProposalRevision, ProvisionOperation, Provider, RequestActor,
  Session, StepState, Work, WorkbenchEvent,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { ChannelExtension, ChannelMessage, ChannelReach } from "../channels/core.ts";
import type { Binding, ButtonRow, ChannelStore } from "../channels/store.ts";
import type { ChannelAdapter, Inbound } from "../channels/types.ts";
import type { SaidFirst } from "./attention.ts";
import type { CaseService } from "./case-service.ts";
import type { OfferRow } from "./offer-store.ts";
import {
  NARROW_LABEL, OFFER_LABEL, OFFER_LINES, caseCreatorRequest, caseNoticeText, casePlanStarted, narrowChoices, narrowGrant, narrowText, offerText, outsideLine, plainPlan,
  readinessFixes, replacedLine, snoozedLine, statusLine, type NarrowChoice,
} from "./offer-text.ts";
import { grantLines } from "./plan-markdown.ts";
import type { ProvisionService } from "./provision-service.ts";
import type { RunService } from "./run-service.ts";
import type { BotService } from "./service.ts";
import type { BotStore } from "./store.ts";

// 0.5.7 D2 (plan § 2.4, § 3.5): from a case an expert filed to a project the person makes with ONE press in the
// messenger, and what the screens read of it.
//
//  1. `propose(caseId, into)` — the person (PC route, or 계획 세우기 on the case's messenger notice): the case is accepted,
//     a creator conversation starts with the case as its first MATERIAL (entrance D; in the finder expert's place for
//     "new", in the project for a workId), the proposal is marked with the case. Same case again → same proposal.
//  2. When that proposal's newest revision has no open question (or the person chose 그대로 진행 at the PC), ONE message
//     goes to each paired chat through the channel core: 계획 보기 / 범위 수정 / 프로젝트 만들기 / 보류.
//  3. A press is first checked by the core (the bound owner of that chat, on that message, gate open, once, not
//     expired); it reaches this module as a button row of the core's own table whose data names the proposal and the
//     revision HASH the message carries. Nothing else from the chat is read: this module has no `message` handler.
//     프로젝트 만들기 approves exactly that hash (an older one: "제안이 바뀌었습니다…", nothing changes) and starts the
//     provisioning, which is keyed on (proposal, hash): two presses, or the PC and the phone at once, make one project.
//
// What cannot be told apart (said plainly): the core knows the chat and the messenger's account id, not the human
// holding the phone — whoever holds the paired, unlocked phone IS the owner to this gateway; and a program running as
// the same OS user with the gateway's token can call the PC routes as the window does (unit B1's stated limit).

export const OFFER_SETTING = "offers.messenger";
const OPEN = new Set<ProjectProposal["state"]>(["draft", "offered", "interviewing"]);
const MADE = new Set<ProjectProposal["state"]>(["approved", "provisioning", "active"]);
const LIVE = new Set<OfferMessage["state"]>(["sending", "held", "sent", "unknown"]);
const KIND = { view: "offer-view", narrow: "offer-narrow", pick: "offer-narrow-pick", make: "offer-make", snooze: "offer-snooze", recheck: "offer-recheck", casePlan: "offer-case-plan", caseSnooze: "offer-case-snooze", accept: "offer-accept" } as const;
const KINDS = new Set<string>(Object.values(KIND));
const BUTTON_TTL = 14 * 86_400_000;

export type OfferDeps = {
  store: BotStore;
  channels: ChannelStore;
  service: BotService;
  provisions: ProvisionService;
  runs: RunService | null;
  cases: () => CaseService | null;
  quietUntil?: (workId: string | null) => number | null;
  sessions: () => ReadonlyMap<string, Session>;
  works: () => ReadonlyMap<string, Work>;
  expert: (id: string) => Expert | null;
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => Session;
  markCreator: (sessionId: string, proposalId: string) => Session;
  /** The creator's first request (shown words in the conversation, the engine reads `engineText`); `actor` null: a person at this PC. */
  send: (sessionId: string, requestId: string, text: string, engineText: string, actor: RequestActor | null) => Promise<unknown>;
  /** Entrance D into a project: the project's own record as the creator's material (creator.ts, entrance B). */
  projectMaterial: (work: Work, provider: Provider) => Promise<string>;
  defaultProvider: () => Provider;
  getMeta: (key: string) => string | null;
  setMeta: (key: string, value: string) => void;
  publish: (event: WorkbenchEvent) => void;
  /** Stored credential values and token shapes hidden (the gateway's peer scrubber) — applied to every engine-written word that leaves. */
  scrub: (text: string) => string;
  subscribe: (listener: (event: WorkbenchEvent) => void) => () => void;
  now?: () => number;
};

type ButtonData = { o?: string; p?: string; h?: string; c?: string; n?: number; x?: NarrowChoice };

export class OfferService implements ChannelExtension {
  private readonly deps: OfferDeps;
  private reach: ChannelReach | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly background = new Set<Promise<unknown>>();
  private unsubscribe: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  /**
   * (0.5.8 52a, rule 14) The attention number (bots/attention.ts), set by talk-wire.ts: a case's notice and a proposal's
   * first message are said FIRST by the system, so each goes to the messenger only when the number admits it; what is
   * over it stays on the PC (the case's notice item, the proposal on the screen). 그대로 진행 and presses are the
   * person's own and are not counted. Absent (0.5.7 tests): everything goes as before.
   */
  attention: SaidFirst | null = null;

  constructor(deps: OfferDeps) { this.deps = deps; }

  private now() { return this.deps.now?.() ?? Date.now(); }
  private get offers() { return this.deps.store.offers; }

  /** One thing at a time (events, presses, the minute's look): a message is never sent twice for one revision. */
  private serial<T>(run: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private track(promise: Promise<unknown>) {
    const kept = promise.catch((error: unknown) => console.error("offers:", error instanceof Error ? error.message : error)).finally(() => this.background.delete(kept));
    this.background.add(kept);
  }

  /** Everything started so far has settled (tests and the rig's route). */
  async idle() {
    for (let round = 0; round < 5; round += 1) {
      await this.chain;
      await Promise.all([...this.background]);
      await new Promise((done) => setTimeout(done, 1));
    }
  }

  // ── life ───────────────────────────────────────────────────────────────────────────────────────

  start(tickMs = 60_000) {
    if (this.unsubscribe) return;
    this.unsubscribe = this.deps.subscribe((event) => {
      if (event.type !== "bots.changed") return;
      if (event.proposalId) { const id = event.proposalId; queueMicrotask(() => this.track(this.serial(() => this.evaluate(id)))); }
      if (event.caseId) { const id = event.caseId; queueMicrotask(() => this.track(this.serial(() => this.evaluateCase(id)))); }
    });
    this.timer = setInterval(() => this.track(this.serial(() => this.tick())), tickMs);
    this.timer.unref?.();
    // At start: whatever moved while the gateway was off (a provisioning resumed, a snooze ended, a chat still held).
    this.track(this.serial(() => this.tick()));
  }

  close() {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The minute's look: proposals with messages (snoozes ending, provisioning to follow) and proposals from cases now offerable. */
  async tick() {
    const ids = new Set([...this.offers.proposals(), ...this.deps.store.list(null).filter((record) => record.caseId && (OPEN.has(record.state) || MADE.has(record.state))).map((record) => record.id)]);
    for (const id of ids) await this.evaluate(id);
    for (const entry of this.deps.cases()?.open() ?? []) {
      if (entry.state === "offered" && entry.notice && this.deps.getMeta("offer:quiet-case:" + entry.id) === String(entry.notice.at)) await this.evaluateCase(entry.id);
    }
  }

  // ── the setting (설정: 전문가의 제안을 메신저로 받기, default on) ─────────────────────────────────

  setting(): { messenger: boolean } { return { messenger: this.deps.getMeta(OFFER_SETTING) !== "off" }; }

  setSetting(input: { messenger?: unknown }): { messenger: boolean } {
    if (typeof input.messenger !== "boolean") throw new HttpError(400, "offer_setting", "messenger는 true 또는 false입니다.");
    this.deps.setMeta(OFFER_SETTING, input.messenger ? "on" : "off");
    this.deps.publish({ type: "bots.changed", proposalId: null, workId: null });
    if (input.messenger) this.track(this.serial(() => this.tick()));
    return this.setting();
  }

  // ── 1. from a case to a proposal ──────────────────────────────────────────────────────────────

  /**
   * The person's 「프로젝트로」 on a case: the proposal of that case (made once; the same case again → the same proposal
   * while it is not declined / expired / superseded). `actor`: who asked (null: the person at this PC).
   */
  async propose(caseId: string, input: { into?: unknown; provider?: unknown }, actor: RequestActor | null = null): Promise<{ proposal: ProjectProposal; session: Session | null; sent: boolean; problem: string | null; again: boolean }> {
    const cases = this.deps.cases();
    if (!cases) throw new HttpError(409, "cases_off", "사안 기능이 켜져 있지 않습니다.");
    const entry = cases.view(caseId).case;
    const sessions = this.deps.sessions(), works = this.deps.works();
    if (entry.proposalId) {
      const record = this.deps.store.record(entry.proposalId);
      if (record && record.state !== "declined" && record.state !== "expired" && record.state !== "superseded") {
        return { proposal: this.deps.store.get(record.id)!, session: record.creatorSessionId ? sessions.get(record.creatorSessionId) ?? null : null, sent: true, problem: null, again: true };
      }
    }
    const into = input.into ?? "new";
    let target: Work | null = null;
    if (into !== "new") {
      const work = typeof into === "string" ? works.get(into) : undefined;
      if (!work || work.archivedAt || work.messengerHome || work.expertHome) throw new HttpError(400, "offer_into", "넣을 프로젝트를 찾지 못했습니다. \"new\" 또는 프로젝트 id를 주세요.");
      target = work;
    }
    // Where the creator works: the project, or the place of the expert who found it last (a retired one cannot host).
    let place: Work | undefined = target ?? undefined;
    if (!place) {
      for (const discovery of [...entry.discoveries].reverse()) {
        const expert = this.deps.expert(discovery.expertId);
        if (expert && expert.state !== "retired") { place = works.get(expert.homeWorkId); if (place) break; }
      }
    }
    if (!place) throw new HttpError(409, "offer_place", "사안을 찾은 전문가의 자리가 없어(퇴역했거나 지웠습니다) 새 프로젝트 계획을 시작할 수 없습니다. 기존 프로젝트를 골라 주세요.");
    if (entry.state === "dismissed" || entry.state === "resolved") throw new HttpError(409, "case_closed", "닫은 사안입니다.");
    const provider: Provider = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : this.deps.defaultProvider();
    // Everything up to the proposal's mark is synchronous: a second call meanwhile finds the proposal.
    const acceptance: CaseAcceptance = cases.accept(caseId);
    const at = this.now(), id = randomUUID();
    let session = this.deps.createSession(place.id, { provider, purpose: `사안 · ${entry.title}`.slice(0, 80) }, false);
    this.deps.store.create({ id, workId: target?.id ?? null, entrance: null, caseId, creatorSessionId: session.id, state: "interviewing", at });
    session = this.deps.markCreator(session.id, id);
    cases.attachProposal(caseId, id);
    this.deps.publish({ type: "bots.changed", proposalId: id, workId: target?.id ?? null, caseId });
    let sent = true, problem: string | null = null;
    try {
      const projects = acceptance.projects.map((workId) => works.get(workId)).filter((work): work is Work => Boolean(work && !work.archivedAt)).map((work) => ({ id: work.id, title: work.title }));
      const text = caseCreatorRequest({
        case: entry, material: acceptance.material, into: target ? { title: target.title } : "new", experts: acceptance.experts, projects,
        projectMaterial: target ? await this.deps.projectMaterial(target, provider) : null,
      });
      await this.deps.send(session.id, `creator-${id}`, "전문가가 찾은 사안으로 계획을 시작합니다.", text, actor);
    } catch (error) {
      sent = false;
      problem = error instanceof Error ? error.message : String(error);
    }
    return { proposal: this.deps.store.get(id)!, session, sent, problem, again: false };
  }

  // ── 2. the message of a proposal revision ─────────────────────────────────────────────────────

  /** The chats a message goes to: every paired chat that is not disconnected (paused / locked ones get it when they open). */
  private bindings(): Binding[] { return this.deps.channels.bindings().filter((binding) => !binding.revokedAt); }

  private revisionOf(proposalId: string, hash: string): { revision: ProposalRevision; number: number } | null {
    const revisions = this.deps.store.revisions(proposalId);
    const index = revisions.findIndex((revision) => revision.hash === hash);
    return index < 0 ? null : { revision: revisions[index]!, number: index + 1 };
  }

  /** Look at one proposal and do what its state asks of its messages. */
  async evaluate(proposalId: string): Promise<void> {
    const record = this.deps.store.record(proposalId);
    if (!record?.caseId) return;
    const rows = this.offers.forProposal(proposalId);
    if (MADE.has(record.state)) {
      for (const row of rows) if (LIVE.has(row.state) && row.hash === record.approvedHash) await this.retire(row, "approved", null, { approvedVia: "pc" });
      for (const row of rows) if ((LIVE.has(row.state) || row.state === "snoozed") && row.hash !== record.approvedHash) await this.retire(row, "replaced", replacedLine("revision"));
      await this.follow(proposalId);
      return;
    }
    if (!OPEN.has(record.state)) {
      for (const row of rows) if (LIVE.has(row.state) || row.state === "snoozed") await this.retire(row, "closed", replacedLine("closed"));
      return;
    }
    const current = this.deps.store.current(proposalId);
    if (!current) return;
    if (record.snoozedUntil && record.snoozedUntil > this.now()) return;
    const hash = current.revision.hash;
    // A newer revision: older messages say so (their buttons stay, so a press answers "제안이 바뀌었습니다").
    for (const row of rows) if (row.hash !== hash && (LIVE.has(row.state) || row.state === "snoozed")) await this.retire(row, "replaced", replacedLine("revision"), { keepButtons: true });
    if (!this.setting().messenger) return;
    const mine = rows.filter((row) => row.hash === hash);
    const proceed = mine.some((row) => row.proceed);
    if (mine.some((row) => LIVE.has(row.state) || row.state === "undeliverable" || row.state === "narrowed")) return;
    // A no-team answer (unit 51d) has no roles or steps and goes too: it is taken with 「이대로 받기」 (STEP 2e).
    const noTeam = this.deps.service.isNoTeamAnswer(proposalId, hash);
    if (!noTeam && (!current.revision.roles.length || !current.revision.steps.length)) return;
    if (!proceed && this.deps.quietUntil?.(record.workId ?? current.revision.targetWorkId ?? null)) return;
    if (!proceed && current.revision.openQuestions.some((question) => !question.answer)) return;
    // (rule 14) Said first by the system: only when the number admits it (the same proposal answers the same).
    if (!proceed && this.attention && this.bindings().length && !this.attention.admit("offer", this.now(), `offer:${proposalId}`)) return;
    // Snoozed ones whose day came: a new message (the old one is over).
    for (const row of mine) if (row.state === "snoozed") this.offers.update(row.id, { state: "replaced" }, this.now());
    await this.sendRevision(proposalId, hash, proceed);
  }

  /** 「그대로 진행」 at the PC: this revision goes to the messenger as it is (its open questions approved unanswered). */
  async offerNow(proposalId: string, hash: unknown): Promise<OfferMessage[]> {
    return this.serial(async () => {
      const record = this.deps.store.record(proposalId);
      if (!record) throw new HttpError(404, "proposal_missing", "제안을 찾지 못했습니다.");
      if (!OPEN.has(record.state)) throw new HttpError(409, "proposal_closed", OFFER_LINES.closed);
      const current = this.deps.store.current(proposalId);
      if (!current || typeof hash !== "string" || current.revision.hash !== hash) throw new HttpError(409, "proposal_changed", OFFER_LINES.changed);
      if (!this.deps.service.isNoTeamAnswer(proposalId, hash) && (!current.revision.roles.length || !current.revision.steps.length)) throw new HttpError(409, "proposal_incomplete", "역할과 단계가 정해지지 않아 보낼 수 없습니다.");
      const rows = this.offers.forProposal(proposalId);
      for (const row of rows) if (LIVE.has(row.state)) await this.retire(row, "replaced", replacedLine("revision"));
      await this.sendRevision(proposalId, hash, true);
      return this.messages(proposalId);
    });
  }

  private async sendRevision(proposalId: string, hash: string, proceed: boolean, only?: Binding) {
    for (const binding of only ? [only] : this.bindings()) {
      const at = this.now();
      const found = this.revisionOf(proposalId, hash);
      if (!found) return;
      const row = this.offers.add({ id: randomUUID(), kind: "proposal", proposalId, caseId: this.deps.store.record(proposalId)?.caseId ?? null, hash, revision: found.number, bindingId: binding.id,
        messenger: binding.kind, state: "sending", messageId: null, ready: false, proceed, line: null, approvedVia: null, noticeAt: null, createdAt: at, updatedAt: at });
      await this.deliver(row);
    }
  }

  /** The message of a row, made now from the records (readiness checked again now). */
  private async compose(row: OfferRow): Promise<{ message: ChannelMessage; ready: boolean } | null> {
    if (row.kind === "case") {
      const entry = row.caseId ? this.deps.cases()?.view(row.caseId).case : null;
      if (!entry) return null;
      const finder = [...entry.discoveries].reverse().map((discovery) => this.deps.expert(discovery.expertId)?.name).find(Boolean) ?? "전문가";
      return { ready: true, message: { text: caseNoticeText(entry, finder, this.deps.scrub), buttons: [[this.spec(row, OFFER_LABEL.casePlan, KIND.casePlan, "case", { c: entry.id, n: row.noticeAt ?? 0 }), this.spec(row, OFFER_LABEL.caseSnooze, KIND.caseSnooze, "case", { c: entry.id, n: row.noticeAt ?? 0 })]], group: { sessionId: `offer:${row.id}` } } };
    }
    const found = row.proposalId && row.hash ? this.revisionOf(row.proposalId, row.hash) : null;
    if (!found || !row.proposalId) return null;
    const view = await this.deps.service.view(row.proposalId);
    const record = this.deps.store.record(row.proposalId)!;
    const entry = record.caseId ? (() => { try { return this.deps.cases()?.view(record.caseId!).case ?? null; } catch { return null; } })() : null;
    const finders = entry ? [...new Set(entry.discoveries.map((discovery) => this.deps.expert(discovery.expertId)?.name ?? null).filter((name): name is string => Boolean(name)))] : [];
    const target = found.revision.targetWorkId ?? record.workId ?? null;
    const ready = view.readiness.length > 0 && view.readiness.every((item) => item.ok);
    // 0.5.8 51d / 51c STEP 2e: a no-team answer is taken with 「이대로 받기」, never 「프로젝트 만들기」.
    const noTeam = this.deps.service.isNoTeamAnswer(row.proposalId, row.hash);
    const text = offerText({ revision: found.revision, number: found.number, case: entry, finders, project: target ? this.deps.works().get(target)?.title ?? null : null,
      expertName: (id) => this.deps.expert(id)?.name ?? null, readiness: view.readiness, scrub: this.deps.scrub });
    const data = { p: row.proposalId, h: row.hash! };
    const buttons = [
      [this.spec(row, OFFER_LABEL.view, KIND.view, "view", data), this.spec(row, OFFER_LABEL.narrow, KIND.narrow, "narrow", data)],
      // 0.5.8 51c (inventory D4): 프로젝트 만들기 is shown also while not ready; pressed then, it answers what is missing.
      [noTeam ? this.spec(row, OFFER_LABEL.accept, KIND.accept, "decide", data) : this.spec(row, OFFER_LABEL.make, KIND.make, "decide", data), this.spec(row, OFFER_LABEL.snooze, KIND.snooze, "decide", data)],
    ];
    return { ready, message: { text, buttons, group: { sessionId: `offer:${row.id}` } } };
  }

  private spec(row: OfferRow, label: string, kind: string, set: string, data: ButtonData) {
    return { label, kind, set, ttl: BUTTON_TTL, data: { o: row.id, ...data } };
  }

  /** Send (or send again, when its chat opened) one row's message, once under its outbox key. */
  private async deliver(row: OfferRow) {
    const reach = this.reach;
    const made = await this.compose(row);
    if (!made) { this.offers.update(row.id, { state: "closed" }, this.now()); return; }
    if (made.ready !== row.ready) this.offers.setReady(row.id, made.ready);
    const key = `offer:${row.id}`;
    const messageId = reach?.running ? await reach.say(row.bindingId, key, made.message) : null;
    const sent = reach?.sent(key) ?? null;
    // Not gone: the chat is paused or locked (held until it opens). May have gone: never sent a second time.
    const state: OfferMessage["state"] = messageId || sent === "sent" ? "sent" : sent === "unknown" || sent === "sending" ? "unknown" : sent === "undeliverable" ? "undeliverable" : "held";
    this.offers.update(row.id, { state, ...(messageId ? { messageId } : {}) }, this.now());
    if (row.proposalId) this.deps.publish({ type: "bots.changed", proposalId: row.proposalId, workId: null, ...(row.caseId ? { caseId: row.caseId } : {}) });
    if (reach && messageId) reach.audit(reach.binding(row.bindingId)!, row.kind === "case" ? "offer.case" : "offer.sent", { target: row.proposalId ?? row.caseId, result: row.hash ? row.hash.slice(0, 12) : null });
  }

  /** A message is over: its state, its buttons retired (unless kept to answer a stale press), its text with one line under it. */
  private async retire(row: OfferRow, state: OfferMessage["state"], line: string | null, options: { keepButtons?: boolean; approvedVia?: "messenger" | "pc" } = {}) {
    const at = this.now();
    const next = this.offers.update(row.id, { state, ...(line !== null ? { line } : {}), ...(options.approvedVia && !row.approvedVia ? { approvedVia: options.approvedVia } : {}) }, at);
    if (row.messageId && !options.keepButtons) this.deps.channels.retireMessage(row.bindingId, row.messageId, at);
    if (row.messageId && line !== null) await this.show(next, line);
    if (row.proposalId) this.deps.publish({ type: "bots.changed", proposalId: row.proposalId, workId: null });
  }

  /** The message's text again (title kept) with the status line under it; no buttons. */
  private async show(row: OfferRow, line: string) {
    if (!row.messageId || !this.reach) return;
    let head = "";
    if (row.kind === "proposal" && row.proposalId && row.hash) {
      const found = this.revisionOf(row.proposalId, row.hash);
      head = found ? `「${found.revision.title}」 · 판 ${found.number}\n` : "";
    } else if (row.caseId) {
      try { const entry = this.deps.cases()?.view(row.caseId).case; head = entry ? `「${entry.title}」\n` : ""; } catch { /* gone */ }
    }
    await this.reach.edit(row.bindingId, row.messageId, `${head}${line}`);
  }

  /** After 프로젝트 만들기: the approved messages show where the making stands (edited only when the line changed). */
  private async follow(proposalId: string) {
    const record = this.deps.store.record(proposalId);
    if (!record || !record.provisionId) return;
    let operation: ProvisionOperation | null = null;
    try { operation = this.deps.provisions.get(record.provisionId); } catch { operation = null; }
    const work = operation ? this.deps.works().get(operation.workId) : undefined;
    let firstStep: { role: string; state: StepState } | null = null;
    if (operation?.runId && this.deps.runs) {
      try {
        const run = this.deps.runs.view(operation.runId).run;
        const step = [...run.steps].sort((a, b) => a.seq - b.seq)[0];
        if (step) firstStep = { role: step.role ?? "팀원", state: step.state };
      } catch { /* not there yet */ }
    }
    for (const row of this.offers.forProposal(proposalId)) {
      if (row.state !== "approved" || row.hash !== record.approvedHash) continue;
      const line = statusLine({ operation, workTitle: work?.title ?? null, firstStep, via: row.approvedVia ?? "pc", at: record.approvedAt ?? row.updatedAt });
      if (line === row.line) continue;
      const next = this.offers.update(row.id, { line }, this.now());
      await this.show(next, line);
    }
  }

  // ── cases' notices in the messenger (the cases unit's rule and cap decide when) ──────────────────

  async evaluateCase(caseId: string): Promise<void> {
    const cases = this.deps.cases();
    if (!cases) return;
    let entry;
    try { entry = cases.view(caseId).case; } catch { return; }
    const rows = this.offers.forCase(caseId);
    if (entry.state !== "offered" || !entry.notice) {
      for (const row of rows) if (LIVE.has(row.state)) await this.retire(row, "closed", entry.state === "accepted" ? "→ 계획을 세우는 중입니다." : entry.state === "snoozed" ? "보류했습니다." : replacedLine("closed"));
      return;
    }
    const noticeAt = entry.notice.at;
    if (this.deps.quietUntil?.(entry.workId)) {
      this.deps.setMeta("offer:quiet-case:" + caseId, String(noticeAt));
      return;
    }
    if (this.deps.getMeta("offer:quiet-case:" + caseId)) this.deps.setMeta("offer:quiet-case:" + caseId, "");
    for (const row of rows) if (LIVE.has(row.state) && row.noticeAt !== noticeAt) await this.retire(row, "replaced", "이 사안의 새 알림을 아래에 보냈습니다.");
    if (!this.setting().messenger || rows.some((row) => row.noticeAt === noticeAt)) return;
    // (rule 14) A case's notice is said first: over the number it stays the PC's notice only (0.5.7's hourly cap stays under it).
    if (this.attention && this.bindings().length && !this.attention.admit("case_notice", this.now(), `case:${caseId}:${noticeAt}`)) return;
    for (const binding of this.bindings()) {
      const at = this.now();
      const row = this.offers.add({ id: randomUUID(), kind: "case", proposalId: null, caseId, hash: null, revision: null, bindingId: binding.id, messenger: binding.kind, state: "sending",
        messageId: null, ready: true, proceed: false, line: null, approvedVia: null, noticeAt, createdAt: at, updatedAt: at });
      await this.deliver(row);
    }
  }

  // ── 3. presses (ChannelExtension) ─────────────────────────────────────────────────────────────

  attach(reach: ChannelReach) { this.reach = reach; }

  /** A chat opened again (resumed, unlocked): its held messages go now, if still wanted. */
  async reopened(binding: Binding) {
    await this.serial(async () => {
      for (const row of this.offers.inState(["held"])) {
        if (row.bindingId !== binding.id) continue;
        if (row.kind === "proposal" && row.proposalId) {
          const record = this.deps.store.record(row.proposalId);
          if (!record || !OPEN.has(record.state) || this.deps.store.current(row.proposalId)?.revision.hash !== row.hash) { this.offers.update(row.id, { state: "replaced" }, this.now()); continue; }
        }
        await this.deliver(row);
      }
    });
  }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (!KINDS.has(row.kind)) return false;
    const data = (row.data ? JSON.parse(row.data) : {}) as ButtonData;
    const ack = (note?: string) => adapter.ackButton(event.ackHandle, note).catch(() => undefined);
    const reply = (text: string, part = "0") => this.reach?.reply(binding.id, `ack:offer:${event.eventId}:${part}`, text);
    await this.serial(async () => {
      const offer = data.o ? this.offers.get(data.o) : null;
      if (!offer || offer.bindingId !== binding.id) { await ack(OFFER_LINES.closed); return; }
      if (row.kind === KIND.casePlan || row.kind === KIND.caseSnooze) return this.pressCase(row.kind, offer, data, binding, ack, reply);
      const proposalId = offer.proposalId, hash = offer.hash;
      // The row of the core's own table and this module's row must agree (both written by the gateway).
      if (!proposalId || !hash || data.p !== proposalId || data.h !== hash) { await ack(OFFER_LINES.closed); return; }
      if (row.kind === KIND.view) return this.pressView(adapter, binding, event, proposalId, hash, ack);
      const record = this.deps.store.record(proposalId);
      const current = this.deps.store.current(proposalId);
      if (record && MADE.has(record.state) && record.approvedHash === hash) { await ack("이미 만들기로 했습니다"); await this.follow(proposalId); return; }
      if (!record || !OPEN.has(record.state)) { await ack(OFFER_LINES.closed); await reply(OFFER_LINES.closed); return; }
      if (!current || current.revision.hash !== hash) {
        this.reach?.audit(binding, "refused", { target: proposalId, result: "offer_changed" });
        await ack(OFFER_LINES.changed);
        await reply(OFFER_LINES.changed);
        return;
      }
      switch (row.kind) {
        case KIND.narrow: return this.pressNarrow(binding, event, offer, current.revision, current.number, ack);
        case KIND.pick: return this.pressPick(binding, offer, current.revision, data.x, ack, reply);
        case KIND.make: return this.pressMake(binding, offer, proposalId, hash, ack, reply);
        case KIND.accept: return this.pressAccept(binding, offer, proposalId, hash, ack, reply);
        case KIND.snooze: return this.pressSnooze(binding, offer, proposalId, ack);
        case KIND.recheck: return this.pressRecheck(binding, offer, proposalId, hash, ack, reply);
      }
    });
    return true;
  }

  private async pressView(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, proposalId: string, hash: string, ack: (note?: string) => Promise<unknown>) {
    const found = this.revisionOf(proposalId, hash);
    if (!found) { await ack(OFFER_LINES.planGone); return; }
    await ack();
    const stale = this.deps.store.current(proposalId)?.revision.hash !== hash;
    // The note's hidden marker line (for Obsidian's reading view) is not for the chat.
    const plan = this.deps.service.plan(proposalId, found.revision, found.number).replace(/^<!-- workbench:plan [^\n]*-->\n/m, "");
    // Security round, finding 4: plain text — a creator-written link never shows a label in place of its address.
    await this.reach?.say(binding.id, `offer-plan:${event.eventId}`, { text: plainPlan(plan, this.deps.scrub, adapter.tables), ...(stale ? { head: `(판 ${found.number}의 계획입니다. ${OFFER_LINES.changed})` } : {}) });
  }

  private async pressNarrow(binding: Binding, event: Extract<Inbound, { type: "button" }>, offer: OfferRow, revision: ProposalRevision, number: number, ack: (note?: string) => Promise<unknown>) {
    await ack();
    const choices = narrowChoices(revision.grant);
    await this.reach?.say(binding.id, `offer-narrow:${event.eventId}`, {
      text: narrowText(grantLines(revision.grant), number, choices, this.deps.scrub),
      ...(choices.length ? { buttons: [choices.map((choice) => this.spec(offer, NARROW_LABEL[choice], KIND.pick, `narrow:${event.eventId}`, { p: offer.proposalId!, h: offer.hash!, x: choice }))] } : {}),
      group: { sessionId: `offer:${offer.id}` },
    });
  }

  /** A narrowing choice: a NEW revision by rule (the grant only gets smaller), then a new message; the old ones retire. */
  private async pressPick(binding: Binding, offer: OfferRow, revision: ProposalRevision, choice: NarrowChoice | undefined, ack: (note?: string) => Promise<unknown>, reply: (text: string, part?: string) => unknown) {
    if (!choice || !(choice in NARROW_LABEL) || !narrowChoices(revision.grant).includes(choice)) { await ack(OFFER_LINES.sameNarrowing); return; }
    const proposalId = offer.proposalId!;
    const { hash: _hash, at: _at, by: _by, readiness, ...draft } = revision;
    const next = { ...draft, grant: narrowGrant(revision.grant, choice) };
    let appended;
    try {
      appended = this.deps.store.append(proposalId, next, readiness, { kind: "messenger", bindingId: binding.id }, this.now(), (now) => { if (!OPEN.has(now.state)) throw new HttpError(409, "proposal_closed", OFFER_LINES.closed); });
    } catch (error) {
      await ack(error instanceof Error ? error.message : OFFER_LINES.closed);
      return;
    }
    this.reach?.audit(binding, "offer.narrow", { target: proposalId, result: choice });
    await ack(`${NARROW_LABEL[choice]}: 판 ${appended.number}`);
    // What can still write or act outside after this narrowing is said in so many words (the new message says it too).
    const left = outsideLine(next.grant);
    if (left) await reply(`${NARROW_LABEL[choice]}(판 ${appended.number}) 뒤에도 남은 것: ${left}`);
    for (const row of this.offers.forProposal(proposalId)) if (row.hash === offer.hash && (LIVE.has(row.state) || row.state === "snoozed")) await this.retire(row, "narrowed", replacedLine("narrowed", appended.number));
    this.deps.publish({ type: "bots.changed", proposalId, workId: this.deps.store.record(proposalId)?.workId ?? null });
    await this.sendRevision(proposalId, appended.revision.hash, offer.proceed);
  }

  /**
   * 프로젝트 만들기: readiness again now, then the approval bound to THIS message's hash, then the provisioning (keyed on
   * the hash: another press, the PC at the same moment, a restart — the same operation). Nothing is asked afterwards.
   */
  private async pressMake(binding: Binding, offer: OfferRow, proposalId: string, hash: string, ack: (note?: string) => Promise<unknown>, reply: (text: string, part?: string) => unknown) {
    const view = await this.deps.service.view(proposalId);
    if (!view.readiness.every((item) => item.ok)) {
      // 0.5.8 51c (inventory D4): answered with what is missing and how to fix it; the message and its button stay.
      this.reach?.audit(binding, "refused", { target: proposalId, result: "not_ready" });
      await ack(OFFER_LINES.notReady);
      await reply(`${OFFER_LINES.notReady} 고칠 것:\n${readinessFixes(view.readiness)}\n고친 뒤 [프로젝트 만들기]를 다시 누르면 됩니다.`);
      return;
    }
    try {
      this.deps.provisions.precheck(proposalId, hash);
      this.deps.service.approve(proposalId, hash, offer.proceed);
    } catch (error) {
      const line = error instanceof Error ? error.message : String(error);
      this.reach?.audit(binding, "refused", { target: proposalId, result: error instanceof HttpError ? error.code : "failed" });
      await ack(line.slice(0, 180));
      await reply(line);
      return;
    }
    this.reach?.audit(binding, "offer.approve", { target: proposalId, result: hash.slice(0, 12) });
    await ack("만드는 중");
    const at = this.now();
    for (const row of this.offers.forProposal(proposalId)) {
      if (row.hash === hash && (LIVE.has(row.state) || row.state === "snoozed")) this.offers.update(row.id, { state: "approved", approvedVia: "messenger" }, at);
      else if (LIVE.has(row.state)) this.offers.update(row.id, { state: "replaced" }, at);
      if (row.messageId) this.deps.channels.retireMessage(row.bindingId, row.messageId, at);
    }
    await this.follow(proposalId);
    // In the background: the press is answered at once; each step's change edits the message (bots.changed → follow).
    this.track(this.deps.provisions.start(proposalId).then(() => this.serial(() => this.follow(proposalId))));
  }

  /**
   * 0.5.8 51c STEP 2e — 「이대로 받기」 for a no-team answer (unit 51d `acceptNoTeam`): bound to THIS message's hash like
   * approving; nothing is provisioned; the line goes into the project note; every message of the proposal says so.
   */
  private async pressAccept(binding: Binding, offer: OfferRow, proposalId: string, hash: string, ack: (note?: string) => Promise<unknown>, reply: (text: string, part?: string) => unknown) {
    let accepted;
    try { accepted = this.deps.service.acceptNoTeam(proposalId, hash, offer.proceed); } catch (error) {
      const line = error instanceof Error ? error.message : String(error);
      this.reach?.audit(binding, "refused", { target: proposalId, result: error instanceof HttpError ? error.code : "failed" });
      await ack(line.slice(0, 180));
      await reply(line);
      return;
    }
    this.reach?.audit(binding, "offer.accept", { target: proposalId, result: hash.slice(0, 12) });
    await ack("받았습니다");
    const line = `받았습니다(팀 없이) · ${binding.kind === "slack" ? "Slack" : "텔레그램"}에서: ${accepted.line}${accepted.problem ? `\n${accepted.problem}` : ""}`;
    for (const row of this.offers.forProposal(proposalId)) if (LIVE.has(row.state) || row.state === "snoozed") await this.retire(row, "approved", line, { approvedVia: "messenger" });
  }

  /** 0.5.8 51c STEP 2c: this module's own message carries the plan in the messenger (no second message from the cards). */
  ownsPlan(proposalId: string): boolean {
    if (!this.setting().messenger) return false;
    return Boolean(this.deps.store.record(proposalId)?.caseId) || this.offers.forProposal(proposalId).length > 0;
  }

  /** 보류: the proposal and its case put off for a day; the message says when it comes back. */
  private async pressSnooze(binding: Binding, offer: OfferRow, proposalId: string, ack: (note?: string) => Promise<unknown>) {
    const proposal = this.deps.service.snooze(proposalId);
    const until = proposal.snoozedUntil ?? this.now() + 86_400_000;
    if (proposal.caseId) { try { this.deps.cases()?.snoozeWithProposal(proposal.caseId, until); } catch { /* the case moved on; the proposal is put off anyway */ } }
    this.reach?.audit(binding, "offer.snooze", { target: proposalId, result: String(until) });
    await ack("보류했습니다");
    for (const row of this.offers.forProposal(proposalId)) if (LIVE.has(row.state)) await this.retire(row, "snoozed", snoozedLine(until));
    void offer;
  }

  private async pressRecheck(binding: Binding, offer: OfferRow, proposalId: string, hash: string, ack: (note?: string) => Promise<unknown>, reply: (text: string, part?: string) => unknown) {
    const view = await this.deps.service.view(proposalId);
    const failed = view.readiness.filter((item) => !item.ok);
    if (failed.length) {
      await ack(OFFER_LINES.notReady);
      await reply(`${OFFER_LINES.notReady} ${failed.map((item) => `${item.label}${item.fix ? ` → ${item.fix}` : ""}`).slice(0, 3).join(" / ")}`);
      return;
    }
    await ack("준비됐습니다");
    await this.retire(offer, "replaced", replacedLine("ready"));
    await this.sendRevision(proposalId, hash, offer.proceed, binding);
  }

  private async pressCase(kind: string, offer: OfferRow, data: ButtonData, binding: Binding, ack: (note?: string) => Promise<unknown>, reply: (text: string, part?: string) => unknown) {
    const cases = this.deps.cases();
    const caseId = offer.caseId;
    if (!cases || !caseId || data.c !== caseId) { await ack(OFFER_LINES.closed); return; }
    let entry;
    try { entry = cases.view(caseId).case; } catch { await ack(OFFER_LINES.caseDone); return; }
    if (kind === KIND.caseSnooze) {
      if (entry.state !== "open" && entry.state !== "offered") { await ack(OFFER_LINES.caseDone); return; }
      const snoozed = cases.snooze(caseId, undefined);
      this.reach?.audit(binding, "offer.case_snooze", { target: caseId });
      await ack("보류했습니다");
      for (const row of this.offers.forCase(caseId)) if (LIVE.has(row.state)) await this.retire(row, "snoozed", snoozedLine(snoozed.snoozedUntil ?? this.now()));
      return;
    }
    if (entry.state === "dismissed" || entry.state === "resolved") { await ack(OFFER_LINES.caseDone); return; }
    await ack("계획을 세웁니다");
    try {
      const result = await this.propose(caseId, { into: "new" }, { kind: "messenger", bindingId: binding.id });
      this.reach?.audit(binding, "offer.case_plan", { target: caseId, result: result.proposal.id });
      const place = result.session ? this.deps.works().get(result.session.workId)?.title ?? "전문가의 자리" : "전문가의 자리";
      for (const row of this.offers.forCase(caseId)) if (LIVE.has(row.state)) await this.retire(row, "closed", result.again ? "이미 계획을 세우는 중입니다." : casePlanStarted(place));
      if (!result.sent && result.problem) await reply(`계획을 시작하지 못했습니다: ${result.problem}`);
    } catch (error) {
      await reply(error instanceof Error ? error.message : String(error));
    }
  }

  // ── what the screens read ──────────────────────────────────────────────────────────────────────

  messages(proposalId?: string | null): OfferMessage[] {
    const rows = proposalId ? this.offers.forProposal(proposalId) : this.offers.list();
    return rows.map(({ noticeAt: _noticeAt, ...row }) => row);
  }

  /** A proposal's messenger state in one word (its newest revision's messages). */
  offerOf(proposalId: string): ProposalOffer | null {
    const record = this.deps.store.record(proposalId);
    if (!record?.caseId) return null;
    const rows = this.offers.forProposal(proposalId);
    if (!this.setting().messenger && !rows.length) return { state: "off", hash: null, at: null, where: [] };
    const hash = MADE.has(record.state) ? record.approvedHash : this.deps.store.current(proposalId)?.revision.hash ?? null;
    const mine = rows.filter((row) => row.hash === hash);
    const where = mine.map((row) => ({ messenger: row.messenger, bindingId: row.bindingId, state: row.state }));
    const at = mine.length ? Math.max(...mine.map((row) => row.updatedAt)) : null;
    const has = (state: OfferMessage["state"]) => mine.some((row) => row.state === state);
    const state: ProposalOffer["state"] = has("approved") ? "approved" : has("snoozed") ? "snoozed" : has("sent") || has("unknown") ? "sent" : has("held") ? "held"
      : !OPEN.has(record.state) && !MADE.has(record.state) ? "closed" : mine.length ? "closed" : OPEN.has(record.state) ? "waiting" : "none";
    return { state, hash, at, where };
  }
}
