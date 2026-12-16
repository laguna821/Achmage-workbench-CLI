import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  CARD_CHANGED, RUN_STATE_LABEL, STEP_STATE_LABEL,
  type CardDecideInput, type CardDecision, type CardPlace, type CardsList, type ChannelKind, type MessengerCommand, type PersonCard, type RunView, type WorkbenchEvent, type WorkflowRun, type WorkflowStep, type Work,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { REFRAME_EFFECT, REFRAME_LABEL, reframeOffered } from "../bots/card-build.ts";
import { TEAM_ACCESS_LABEL, teamAccessTo } from "../bots/card-service.ts";
import { cardScreenUrl, messengerMay } from "@workbench/contracts";
import { CHANGED_LINE, GONE_LINE, allowedAt, boardBlocks, boardText, buttonLabel, cardParts, decidedLine, lineWith, oneLine, partsOfCard, whereToDecide, type Marked } from "./cardmsg-text.ts";
import { everyday } from "./words.ts";
import type { CardMessageRow, CardShown, MobileStore, Pending, PlaceRow, RunOrigin } from "./cardmsg-store.ts";
import type { ChannelExtension, ChannelMessage, ChannelReach, MessagePlace } from "./core.ts";
import { SLACK_CHANNEL_SCOPES } from "./slack.ts";
import type { Binding, ButtonRow } from "./store.ts";
import type { ChannelAdapter, ChatRef, Inbound } from "./types.ts";
import { HAND_HELP, currentStep, handWords, handoverNoticeText, handovers, stepOfCard, type HandWords, type HandsRuns, type HandsStore } from "./cardmsg-hands.ts";
import { safeName } from "../bots/hands-files.ts";

// The person's cards in Telegram and Slack (0.5.8 unit 51c; plan § 4 rule 16, § 5.10 M1 · M2, HC-22 – 26).
//
// A channel module beside the credential store's and the offers' (core.ts ChannelExtension). It reads THE list
// (`bots.cards.list()`) and decides through THE function (`decideFrom(place, …)`), with the place written here from the
// adapter the press or the line came through — never from a message. A press reaches it only as the core's own button
// row (random token → gateway-written {card id, choice id, the revision that was shown}), already checked by the core:
// the paired person, in the chat and on the message it was sent to, the chat's gate open, one press, not expired. The
// card service compares the revision with the card as it is now: a press on an old message answers CARD_CHANGED and
// decides nothing; a replay is refused by the core (one press) or answered with the first result (same revision).
//
// Places (M2): Telegram — one topic per project with a team and per expert in the private chat (Bot API: setMySettings,
// createForumTopic, message_thread_id), or, where topics cannot be turned on, a header line 「…」 and reply chains. Slack —
// a thread per run in the DM, or a private channel per project when the app holds the channel scopes (the bot makes it
// and invites the paired person); experts stay in the DM. 지금 판: Telegram one pinned message (continued in a second when
// long) edited when the list changes, at most once per the adapter's edit gap; Slack the Home tab (views.publish) once the
// app has shown it, else an updated DM message (pinned when pins:write is held).

const DAY = 86_400_000;
const BUTTON_TTL = 14 * DAY;
const ANSWER_WAIT = 10 * 60_000;
/** 0.6.4 E3: the buttons that change a team's access under an approval made in the messenger (contracts BUTTON_ACTION). */
const TEAM_ACCESS_KIND = { local: "team-access-local", plan: "team-access-plan" } as const;
/** 「멈춤」 pauses the place's run; 「멈춰」 alone is the chat's stop word (core.ts, heard first everywhere: `stopIn`). */
const PAUSE_WORDS = new Set(["멈춰", "멈춤"]);
/** How often one card is sent again when its message could not be delivered (a deleted topic, a channel gone). */
const SEND_TRIES = 3;
/** How often a failed edit of a card's message is tried before a new message says it instead. */
const EDIT_TRIES = 3;
const EDIT_GAP_MS = 500;
const RESUME_WORDS = new Set(["이어", "이어 가기", "이어가기"]);
const BOARD_WORDS = new Set(["지금", "지금 판"]);
const PLACE_HELP = "이 자리에서는 카드의 버튼, 카드에 대한 답장(「답하기」 뒤), 「멈춰」 · 「멈춤」 · 「이어」 · 「지금」을 받습니다.";

/** What the module calls on the gateway's card service (bots/card-service.ts); nothing else decides. */
export type CardsApi = {
  list(): Promise<CardsList>;
  decideFrom(place: CardPlace, cardId: string, input: CardDecideInput): Promise<CardDecision>;
  pauseFrom(place: CardPlace, runId: string): Promise<RunView>;
  resumeFrom(place: CardPlace, runId: string): Promise<RunView>;
  /** 0.5.8 51g: 「질문을 바꾼다」 (the card keeps waiting; one line says where the creator's conversation is). */
  reframeFrom?(place: CardPlace, cardId: string): Promise<string>;
  /** 0.6.4 E3: the access of the team a plan made, changed from here (one line of what happened). */
  teamAccessFrom?(place: CardPlace, proposalId: string, local: boolean): Promise<string>;
  /** Whether this gateway can call the creator back (else the messenger does not offer it). */
  readonly reframes?: boolean;
};

export type MobileCardsOptions = {
  cards: CardsApi;
  store: MobileStore;
  /** Every paired chat (the channel store's bindings). */
  bindings: () => Binding[];
  /** The command level of a messenger (설정 › 메신저; default 전부). */
  level: (kind: ChannelKind) => MessengerCommand;
  runs: () => WorkflowRun[];
  works: () => ReadonlyMap<string, Work>;
  /** An expert's desk conversation (what the person writes in the expert's topic goes there), or null. */
  expertDesk?: (expertId: string) => string | null;
  /** The expert a conversation belongs to (its desk, or a talk with it): its answers come back in the expert's topic. */
  expertOfSession?: (sessionId: string) => string | null;
  /** Stop a conversation's turn (the stop word in an expert's topic): true when something was stopped. */
  interrupt?: (sessionId: string) => Promise<boolean>;
  expertName?: (expertId: string) => string | null;
  /** A proposal the 0.5.7 offers module already put in the messenger (its own message): no second card for it. */
  offered?: (proposalId: string) => boolean;
  subscribe?: (listener: (event: WorkbenchEvent) => void) => () => void;
  /** 0.5.8 54c: the phone screen's page address when the gateway knows one (devices/service.ts `screenUrl`), else null. */
  screenUrl?: () => string | null;
  /** Where a long card's file is written (`<dataDir>/channels/cards`); none: no file. */
  dataDir?: string | null;
  now?: () => number;
  /** The least time between two edits of the 지금 판 (default: the adapter's own minimum edit gap). */
  boardGapMs?: number;
  /** A look at the list even without an event (default a minute; 0: none). */
  tickMs?: number;
  /**
   * Rule 14 (unit 52a's attention number, wired at merge): before a card message is PUSHED — a system-initiated card asks
   * "suggestion" (refused: no message; the card stays on the PC and on the 지금 판, where the person looks), every other
   * card "waiting_decision" (always admitted, never counted). `ref` = the card id (the same ref gets the same answer).
   * Default: admit everything.
   */
  snooze?: { until(workId: string | null): number | null; tomorrow(workId: string | null): unknown };
  saidFirst?: SaidFirstGate;
  /** A message's buttons retired in the core's table (the channel store's `retireMessage`). */
  retire?: (bindingId: string, messageId: string, at: number) => void;
  /** Ordinary log lines (never a token, never a card's text). */
  note?: (what: string, error?: unknown) => void;
  /** 0.5.8 53a (M4): the run service's hand functions, and where hand-over notices are kept. */
  teams?: () => { workId: string; title: string; teamId?: string; members?: string[] }[];
  questions?: MobileQuestions;
  resultDelivery?: Pick<import("./service.ts").ChannelService["resultDelivery"], "deliver" | "retry" | "runForReply" | "sourceForReply" | "canUsePlace" | "dmThread" | "recoverToDm">;
  hands?: HandsRuns;
  handStore?: HandsStore;
  /**
   * 0.5.8 55b (E1, HC-25): a line said in a project's place is a request to that project's approved team — the same
   * function as the PC's 「무엇을 맡길까요」 (bots/userview-service.ts `requestTeam`); it answers the line to reply with.
   */
  request?: (workId: string, line: string, place: CardPlace) => import("@workbench/contracts").RequestStarted;
};

export type MobileQuestions = {
  current: (proposalId: string) => { hash: string; questions: { id: string; text: string }[] } | null;
  answer: (proposalId: string, questionId: string, text: string, hash: string, place: CardPlace) => void;
};

type CardButton = { c: string; o: string; r: string };
/** The minimal shape of 52a's `SaidFirst` this module needs (declared here so the branch compiles without it). */
export type SaidFirstGate = { admit(kind: "suggestion" | "waiting_decision", at: number, ref?: string): boolean };
/** What another module (52a's invitations) asks a place for. */
export type PlaceTarget = { kind: "expert"; expertId: string } | { kind: "project"; workId: string } | { kind: "run"; runId: string };
/** 「답하기」 pressed: the next line SAID IN THE SAME PLACE (or as a reply to the card) is the answer (finding 10). */
type Where = { key: string; title: string | null; to: MessagePlace; header: string | null; chatId: string; thread: string | null; runThread?: string | null };

const placeLabel = (kind: ChannelKind): CardPlace => kind;
/** 51g: the button id of 「질문을 바꾼다」 on a card's message (not a registry choice: never sent to `decideFrom`). */
const REFRAME_CHOICE = "reframe";
const errorLine = (error: unknown) => (error instanceof HttpError ? error.message : "처리하지 못했습니다. PC에서 확인해 주세요.");

export class MobileCards implements ChannelExtension {
  private readonly options: MobileCardsOptions;
  private reach: ChannelReach | null = null;
  private chain: Promise<void> = Promise.resolve();
  private queued = false;
  private timer: NodeJS.Timeout | null = null;
  private release: (() => void) | null = null;
  private readonly boardTimers = new Map<string, NodeJS.Timeout>();
  private readonly boardAt = new Map<string, number>();
  /** Per bot: whether topics are on in its private chats (asked once per run of the gateway). */
  private readonly topicsOn = new Map<string, Promise<boolean>>();
  private readonly scopesRead = new Map<string, Promise<string[] | null>>();
  private closed = false;
  private boardSeq = 0;
  /** Card messages whose card was gone without a decision at the last look (said "gone" at the next). */
  private readonly gone = new Set<string>();
  /** Per card message (binding|card|revision): sends that did not arrive, and failed edits (findings 8, 9). */
  private readonly tries = new Map<string, number>();
  private readonly edits = new Map<string, { count: number; at: number }>();
  private seq = 0;

  constructor(options: MobileCardsOptions) {
    this.options = options;
  }

  private now() { return this.options.now?.() ?? Date.now(); }
  private note(what: string, error?: unknown) { this.options.note?.(what, error); }

  attach(reach: ChannelReach) {
    this.reach = reach;
  }

  /** Rule 14's gate, set after construction (main.ts hands 52a's attention number here at the merge). */
  set saidFirst(gate: SaidFirstGate | null) { if (gate) this.options.saidFirst = gate; else delete this.options.saidFirst; }

  /** Listen for changes (every bots.changed re-reads the list) and look once a minute anyway. */
  start() {
    this.closed = false;
    this.release = this.options.subscribe?.((event) => { if (event.type === "bots.changed") this.schedule(); }) ?? null;
    const every = this.options.tickMs ?? 60_000;
    if (every > 0) { this.timer = setInterval(() => this.schedule(), every); this.timer.unref(); }
    this.prune();
    this.schedule();
  }

  close() {
    this.closed = true;
    this.release?.();
    this.release = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const timer of this.boardTimers.values()) clearTimeout(timer);
    this.boardTimers.clear();
  }

  /** Everything set in motion has settled (tests and the rig wait on this). */
  async idle() {
    for (let round = 0; round < 4; round += 1) {
      await this.chain;
      await new Promise((done) => setTimeout(done, 1));
      if (!this.queued) await this.chain;
    }
  }

  /** One look at the list, behind the one before (changes that come together are looked at once). */
  schedule() {
    if (this.queued || this.closed) return;
    this.queued = true;
    this.chain = this.chain.then(async () => {
      this.queued = false;
      await this.sync().catch((error: unknown) => this.note("cards_sync_failed", error));
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work);
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  private active(binding: Binding): boolean {
    return !binding.revokedAt && !binding.lockedAt && !binding.pausedAt && this.options.level(binding.kind) !== "off";
  }

  private async sync() {
    const reach = this.reach;
    if (!reach?.running || this.closed) return;
    const list = await this.options.cards.list();
    for (const found of this.options.bindings()) {
      const binding = reach.binding(found.id) ?? found;
      const adapter = reach.adapterOf(binding);
      if (!adapter || !this.active(binding)) continue;
      await this.syncBinding(binding, adapter, list).catch((error: unknown) => this.note("cards_binding_failed", error));
    }
  }

  /** The cards this chat shows: every open card of the list but a plan the 0.5.7 offers module puts there itself. */
  private shownCards(list: CardsList): PersonCard[] {
    return list.cards.filter((card) => !(card.kind === "plan_approval" && card.subject.proposalId && this.options.offered?.(card.subject.proposalId)));
  }

  private visibleRun(binding: Binding, runId: string | null | undefined): boolean {
    const origin = runId ? this.options.store.originOfRun(runId) : null;
    return !origin || origin.bindingId === binding.id;
  }

  private visibleCards(binding: Binding, list: CardsList): PersonCard[] {
    return this.shownCards(list).filter((card) => this.visibleRun(binding, card.subject.runId));
  }

  private rowKey(bindingId: string, cardId: string, revision: string) { return `${bindingId}|${cardId}|${revision}`; }

  private async syncBinding(binding: Binding, adapter: ChannelAdapter, list: CardsList) {
    const store = this.options.store;
    const cards = this.visibleCards(binding, list);
    // Messages whose card changed or no longer waits: closed with a line (the new revision is sent below).
    for (const row of store.openCards(binding.id)) {
      const now = cards.find((card) => card.id === row.cardId);
      if (now && now.revision === row.revision) continue;
      if (now) { await this.closeMessage(binding, row, lineWith(CHANGED_LINE, row.card.headline)); continue; }
      const decided = store.lastDecision(row.cardId);
      const seen = this.rowKey(binding.id, row.cardId, row.revision);
      if (!decided && !this.gone.has(seen)) {
        // A decision is written right after the change it made is published: look once more before saying "gone".
        this.gone.add(seen);
        setTimeout(() => this.schedule(), 300).unref();
        continue;
      }
      this.gone.delete(seen);
      const choice = decided ? row.card.choices.find((entry) => entry.id === decided.choiceId) : null;
      await this.closeMessage(binding, row, decided ? decidedLine(row.card.headline, choice ? buttonLabel(choice) : decided.choiceId, decided.place, decided.at) : lineWith(GONE_LINE, row.card.headline));
    }
    for (const card of cards) {
      if (this.options.snooze?.until(card.subject.workId)) continue;
      const row = store.cardRow(binding.id, card.id, card.revision);
      if (row?.state === "open") continue;
      // Finding 3: a card that left the list and came back at the same revision (멈춰 → 이어, a passing tick) and was not
      // decided there is sent again, under a new key, with live buttons — no waiting card becomes undecidable here.
      if (row && store.lastDecision(card.id)?.revision === card.revision) continue;
      // Rule 14: only what the system says first is counted; a team waiting on the person is always said.
      const gate = this.options.saidFirst;
      if (!row && gate && !gate.admit(card.systemInitiated ? "suggestion" : "waiting_decision", this.now(), card.id)) continue;
      await this.sendCard(binding, adapter, card, Boolean(row));
    }
    await this.board(binding, adapter, { ...list, cards: cards.filter(card => !this.options.snooze?.until(card.subject.workId)) }, false);
    if (this.options.resultDelivery) {
      for (const run of this.options.runs()) {
        const origin = this.options.store.originOfRun(run.id);
        if (origin?.bindingId === binding.id) await this.options.resultDelivery.deliver(binding, adapter, this.reach!, run, origin.to);
      }
    }
    if (this.options.hands && this.options.handStore) await this.syncHandovers(binding, adapter).catch((error: unknown) => this.note("hand_notice_failed", error));
    await this.syncTeamProgress(binding, adapter);
  }

  private async syncTeamProgress(binding: Binding, adapter: ChannelAdapter) {
    const teams = new Map(this.options.teams?.().map(team => [team.teamId, team]));
    if (!teams.size) return;
    const store = this.options.store;
    const runs = this.options.runs();
    // A finished run predating pairing, or a run in another chat, cannot introduce the project to this binding.
    const recentAfter = Math.max(binding.createdAt, this.now() - DAY);
    const started = new Set(runs.filter(run => !store.originOfRun(run.id) && (!run.endedAt || run.endedAt >= recentAfter)).map(run => run.teamId));
    for (const team of teams.values()) {
      if (!team.teamId || this.options.snooze?.until(team.workId) || started.has(team.teamId)) continue;
      const where = await this.where(binding, adapter, { subject: { workId: team.workId, work: team.title } });
      if (where.chatId === binding.chatId && !where.thread) continue;
      const text = [`「${oneLine(team.title)}」 팀 구성을 마쳤습니다.`, ...(team.members ?? []).map(oneLine)].join("\n");
      await this.reach!.say(binding.id, `mteamready:${binding.id}:${team.teamId}:${where.chatId}:${where.thread ?? ""}`,
        { text, to: where.to, plain: true, silent: true, ...(where.chatId !== binding.chatId ? { privateRecipient: binding.userId } : {}) });
    }
    for (const run of runs) {
      const team = teams.get(run.teamId);
      if (this.options.snooze?.until(run.workId) || !team || team.workId !== run.workId || !this.visibleRun(binding, run.id)) continue;
      if (run.endedAt && run.endedAt < Math.max(binding.createdAt, this.now() - DAY)) continue;
      const where = await this.where(binding, adapter, { subject: { workId: run.workId, work: team.title, runId: run.id, run: run.title } });
      const thread = where.runThread ?? where.to.thread ?? "";
      const to = { ...where.to, ...(thread ? { thread } : {}) };
      const members = team.members ?? [...new Set(run.steps.flatMap(step => step.role ? [step.role] : []))];
      const step = currentStep(run);
      const count = run.steps.filter(s => s.state === "verified" || s.state === "skipped").length;
      const lines = [`「${oneLine(team.title)}」 · ${oneLine(run.title)}`, `팀원 · ${members.map(oneLine).join(" / ")}`,
        `${run.paused ? "멈춤" : RUN_STATE_LABEL[run.state]} · ${count}/${run.steps.length}단계 마침`];
      if (step && !run.endedAt) lines.push(`${step.seq}단계 · ${oneLine(step.role ?? "팀원")} · ${STEP_STATE_LABEL[step.state]}`);
      const text = lines.join("\n");
      const prior = store.progress(binding.id, run.id, where.chatId, thread);
      if (prior?.text === text) continue;
      if (this.options.resultDelivery && !await this.options.resultDelivery.canUsePlace(binding, adapter, to)) continue;
      const message = { text, plain: true, silent: true, to, ...(where.chatId !== binding.chatId ? { privateRecipient: binding.userId } : {}) };
      if (prior) {
        const changed = await this.reach!.update(binding.id, prior.message_id, message);
        if (changed === "ok") store.saveProgress(binding.id, run.id, where.chatId, thread, prior.message_id, text);
        if (changed !== "closed") continue;
      }
      const key = `mprogress:${binding.id}:${run.id}:${where.chatId}:${thread}:${prior?.message_id ?? "first"}`;
      const id = await this.reach!.say(binding.id, key, message);
      if (id) store.saveProgress(binding.id, run.id, where.chatId, thread, id, text);
    }
  }

  // ── 0.5.8 53a (M4): hand-over notices and the person's hands from here ─────────────────────────

  /**
   * One silent message per hand-over (a finished step's hand-over document whose next step exists), in the run's place,
   * with the document as a file: what the person reads, corrects and sends back with 「이렇게 고쳐서 넘겨」. Only hand-overs
   * of the last day (a chat paired later is not flooded with old ones); a new revision is a new notice.
   */
  private async syncHandovers(binding: Binding, adapter: ChannelAdapter) {
    const reach = this.reach!;
    const store = this.options.handStore!;
    const works = this.options.works();
    for (const run of this.options.runs()) {
      if (this.options.snooze?.until(run.workId)) continue;
      const origin = this.options.store.originOfRun(run.id);
      if (origin && origin.bindingId !== binding.id) continue;
      if (origin && this.options.resultDelivery && !await this.options.resultDelivery.canUsePlace(binding, adapter, this.destination(binding, origin))) continue;
      for (const handover of handovers(run)) {
        if (store.has(binding.id, handover.step.id, handover.sha256)) continue;
        if ((handover.step.endedAt ?? 0) < this.now() - DAY && !(handover.step.handoverEdits ?? []).some((edit) => edit.at >= this.now() - DAY)) continue;
        const work = works.get(run.workId);
        const where = await this.where(binding, adapter, { subject: { workId: run.workId, work: work?.title ?? null, runId: run.id, run: run.title } } as PersonCard);
        const to: MessagePlace = binding.kind === "slack" && where.runThread ? { ...where.to, thread: where.runThread } : where.to;
        if (this.options.resultDelivery && !await this.options.resultDelivery.canUsePlace(binding, adapter, to)) continue;
        const abs = work ? resolve(work.cwd, handover.path) : null;
        const files = !(origin && this.options.resultDelivery) && abs && existsSync(abs) ? [{ path: abs, name: basename(handover.path), mime: "text/markdown" }] : [];
        const text = handoverNoticeText({ run, step: handover.step, next: handover.next, path: handover.path, revision: handover.revision, by: handover.step.by ?? "member", edited: Boolean(handover.step.handoverEdits?.length), header: where.header });
        const key = `mhand:${binding.id}:${handover.step.id}:${handover.sha256 ?? "-"}`;
        const messageId = await reach.say(binding.id, key, { text, plain: true, silent: true, to, ...(where.chatId !== binding.chatId ? { privateRecipient: binding.userId } : {}), ...(files.length ? { files } : {}) });
        if (!messageId) continue;
        store.add({ bindingId: binding.id, stepId: handover.step.id, runId: run.id, revision: handover.revision, sha256: handover.sha256, messageId, chatId: where.chatId, thread: to.thread ?? null, at: this.now() });
        if (where.key !== "main") this.options.store.setLast(binding.id, where.key, messageId);
        reach.audit(binding, "hand.notice", { target: handover.step.id });
      }
    }
  }

  /** Files the person sent with the line (at most five, each within the messenger's limit), in a folder of their own. */
  private async received(adapter: ChannelAdapter, event: Extract<Inbound, { type: "message" }>): Promise<{ dir: string | null; files: { name: string; path: string }[] }> {
    if (!event.files.length || !this.options.dataDir) return { dir: null, files: [] };
    if (event.files.length > 5) throw new HttpError(400, "hand_files", "한 번에 다섯 파일까지 보낼 수 있습니다.");
    const dir = join(this.options.dataDir, "channels", "hands", `${this.now()}-${randomBytes(4).toString("hex")}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const files: { name: string; path: string }[] = [];
    const limit = Math.min(adapter.limits.downloadBytes, 64 * 1024 * 1024);
    try {
      for (const file of event.files) {
        if (file.size > limit) throw new HttpError(400, "hand_file_large", `${safeName(file.name)}: 파일이 너무 큽니다.`);
        const path = join(dir, `${files.length}-${safeName(file.name)}`);
        await adapter.download(file, path);
        if (statSync(path).size > limit) throw new HttpError(400, "hand_file_large", `${safeName(file.name)}: 파일이 너무 큽니다.`);
        files.push({ name: file.name, path });
      }
      return { dir, files };
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * M4: 「내가」 / 「이렇게 고쳐서 넘겨」 / 「다시: …」 said in a run's place or as a reply to a step's message — the same gateway
   * functions as the PC, the place this adapter's kind, under the command level (they act, so 「전부」 only).
   */
  private async hand(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, words: HandWords, place: PlaceRow | null, card: CardMessageRow | null, reply: (text: string, part?: string) => Promise<unknown>, level: MessengerCommand): Promise<boolean> {
    const hands = this.options.hands!;
    if (!allowedAt(level, "answer")) { await reply(whereToDecide(level, binding.kind)); return true; }
    const runs = this.options.runs();
    const noticeOf = (ref: string | undefined) => (ref ? this.options.handStore?.byMessage(binding.id, ref) ?? null : null);
    const foundNotice = noticeOf(event.replyTo) ?? noticeOf(event.thread);
    const notice = foundNotice?.chatId === event.chat.chatId ? foundNotice : null;
    const source = event.replyTo ? this.options.resultDelivery?.sourceForReply(binding.id, event.chat.chatId, event.replyTo) : null;
    let run: WorkflowRun | null = null;
    if (notice) run = runs.find((entry) => entry.id === notice.runId) ?? null;
    else if (source) run = runs.find((entry) => entry.id === source.runId) ?? null;
    else if (card?.card.runId) run = runs.find((entry) => entry.id === card.card.runId) ?? null;
    else if (place?.key.startsWith("run:")) run = runs.find((entry) => entry.id === place.key.slice(4)) ?? null;
    else if (place?.key.startsWith("project:")) {
      const live = runs.filter((entry) => entry.workId === place.key.slice(8) && entry.state !== "done" && entry.state !== "cancelled");
      if (live.length > 1) { await reply("이 프로젝트에 일감이 여러 개 있습니다. 그 일감의 카드나 인계 문서 알림에 답장으로 보내 주세요."); return true; }
      run = live[0] ?? null;
    }
    if (!run || run.state === "done" || run.state === "cancelled") { await reply("여기서 손댈 일감이 없습니다(끝났거나 찾지 못했습니다). 일감의 카드나 인계 문서 알림에 답장으로 보내 주세요."); return true; }
    const where = placeLabel(binding.kind);
    const named = (step: WorkflowStep) => `${step.seq}단계 「${oneLine(step.role ?? "팀원")}」`;
    let received: { dir: string | null; files: { name: string; path: string }[] } = { dir: null, files: [] };
    try {
      const target: MessagePlace = { chatId: event.chat.chatId };
      const delivery = this.options.resultDelivery;
      if (delivery && !await delivery.canUsePlace(binding, adapter, target)) return true;
      received = await this.received(adapter, event);
      const fresh = this.reach?.binding(binding.id);
      if (!fresh || !this.active(fresh) || !allowedAt(this.options.level(binding.kind), "answer")) return true;
      if (delivery && !await delivery.canUsePlace(fresh, adapter, target)) return true;
      const files = received.files;
      if (words.kind === "take") {
        const target = (card ? stepOfCard(run, card.cardId) : null) ?? currentStep(run);
        if (!target) { await reply("지금 넘겨받을 단계가 없습니다."); return true; }
        if (words.rest || files.length) {
          const view = await hands.handIn(run.id, target.id, { text: words.rest || null }, where, files);
          const next = view.run.steps.find((entry) => entry.seq > target.seq && entry.state !== "skipped");
          await reply(`${named(target)}를 사람이 직접 한 결과로 넣었습니다${next ? `. ${named(next)}가 이 결과를 받습니다` : ""}. 팀원이 하던 것은 이전 시도로 남았습니다.`);
        } else {
          await hands.takeOver(run.id, target.id, {}, where);
          await reply(`${named(target)}를 넘겨받았습니다(팀원의 턴은 멈췄고, 하던 것은 이전 시도로 남았습니다). 결과를 이 자리에 「내가」와 함께 글이나 파일로 보내 주세요. PC에서도 넣을 수 있습니다.`);
        }
      } else if (words.kind === "again") {
        const target = (notice ? run.steps.find((entry) => entry.id === notice.stepId) ?? null : null) ?? (card ? stepOfCard(run, card.cardId) : null) ?? currentStep(run);
        if (!target) { await reply("다시 할 단계를 찾지 못했습니다."); return true; }
        if (!words.rest) { await reply("「다시:」 뒤에 붙일 한 문장을 적어 주세요."); return true; }
        await hands.again(run.id, target.id, { note: words.rest }, where);
        await reply(`그 말을 붙여 ${named(target)}를 다시 합니다. 앞 시도의 결과는 이전 시도로 남습니다.`);
      } else {
        // Slack: a line in the run's thread cannot reply to one message — it is about the run's latest hand-over.
        const choices = handovers(run);
        const selected = /^(\d+)단계\s+(초판|\d+판)\s+수정본[：:]/u.exec(event.text.trim());
        const chosen = selected ? choices.find((item) => item.step.seq === Number(selected[1]) && (item.revision === null ? "초판" : `${item.revision}판`) === selected[2]) : null;
        if (selected && !chosen) { await reply(CARD_CHANGED); return true; }
        const contextual = binding.kind === "slack" || place?.key === `run:${run.id}`;
        if (contextual && !source && !notice && !chosen && choices.length && (choices.length > 1 || choices[0]!.step.handoverEdits?.length)) {
          await reply(["수정할 인계판을 골라 같은 가닥에 파일이나 본문을 보내 주세요.", ...choices.map((item) => `${item.step.seq}단계 ${item.revision === null ? "초판" : `${item.revision}판`} 수정본:`)].join("\n"));
          return true;
        }
        const id = source?.stepId ?? chosen?.step.id ?? (contextual && choices.length === 1 ? choices[0]!.step.id : null);
        const about = notice ?? (id ? this.options.handStore?.forStep(binding.id, id) ?? null : null);
        const producer = about ? run.steps.find((entry) => entry.id === about.stepId) ?? null : null;
        if (!producer || !about) { await reply("「이렇게 고쳐서 넘겨」는 인계 문서 알림에 답장으로, 고친 파일 전체와 함께 보내 주세요."); return true; }
        const markdown = files.find((file) => /\.md$/i.test(file.name)) ?? null;
        const submitted = /^(?:\d+단계\s+(?:초판|\d+판)\s+)?수정본[：:]\s*/u.test(event.text.trim());
        if (files.length || submitted) {
          const data = markdown ? readFileSync(markdown.path) : submitted ? Buffer.from(words.rest) : Buffer.alloc(0);
          const view = await hands.editHandoverWith(run.id, producer.id, { data, shown: about.revision, shownHash: about.sha256,
            attachments: files.filter((file) => file !== markdown), source }, where);
          const next = view.run.steps.find((entry) => entry.seq > producer.seq && entry.state !== "skipped");
          const stale = next?.handoverStale ?? null;
          await reply(`고친 파일을 인계 문서의 새 판(${stale?.to ?? view.run.steps.find((entry) => entry.id === producer.id)?.outputs.find((output) => output.handover)?.revision ?? "?"}판)으로 넣었습니다.${next ? stale ? ` ${named(next)}는 앞 판으로 이미 시작했습니다. PC나 휴대폰 화면에서 「고친 판으로 이 단계 다시」 또는 「그대로 두기」를 골라 주세요.` : ` ${named(next)}가 그 판을 받습니다.` : ""}`);

        } else if (words.rest) {
          await hands.again(run.id, producer.id, { note: words.rest }, where);
          await reply(`파일이 없어 인계 문서의 새 판은 만들지 않았습니다(글로 적은 지시로 문서를 고치지 않습니다). 대신 그 말을 붙여 ${named(producer)}를 다시 합니다. 앞 시도의 결과는 이전 시도로 남습니다.`);
        } else {
          await reply("고친 파일 전체를 이 알림에 답장으로 보내 주세요(「이렇게 고쳐서 넘겨」와 함께).");
        }
      }
      this.reach?.audit(binding, `hand.${words.kind}`, { target: run.id });
    } catch (error) {
      this.reach?.audit(binding, "refused", { target: run.id, result: error instanceof HttpError ? error.code : "failed" });
      if (!(error instanceof HttpError)) this.note("hand_failed", error);
      await reply(errorLine(error));
    } finally {
      if (received.dir) rmSync(received.dir, { recursive: true, force: true });
    }
    this.schedule();
    return true;
  }

  // ── a card as messages ────────────────────────────────────────────────────────────────────

  private buttonsOf(card: { id: string; revision: string; choices: { id: string; label: string }[] }): ChannelMessage["buttons"] {
    return card.choices.map((choice) => [{ label: buttonLabel(choice), kind: "card", data: { c: card.id, o: choice.id, r: card.revision } satisfies CardButton, set: `card:${card.id}:${card.revision}`, ttl: BUTTON_TTL }]);
  }

  /**
   * The whole card in order — head, the four lines, the basis with the request verbatim and complete, the choices — split
   * by the adapter over as many messages as needed, the buttons on the LAST part only after every part before it went
   * (finding 4; the same on both messengers). A send that did not arrive leaves no row: it is sent again under a new key
   * at the next look (at most SEND_TRIES), and a place that is gone (a deleted topic, an archived channel) is dropped and
   * made again (finding 9).
   */
  /** 「화면에서 열기」: the card's address on the phone screen, or null (no address known, or not a page address). */
  private screenLink(cardId: string): string | null {
    const base = this.options.screenUrl?.() ?? null;
    if (!base) return null;
    try { return cardScreenUrl(base, cardId); } catch { return null; }
  }

  private async sendCard(binding: Binding, adapter: ChannelAdapter, listed: PersonCard, again: boolean) {
    const reach = this.reach!;
    let card = this.withReframe(listed);
    const proposalId = card.subject.proposalId;
    const questions = proposalId && (card.kind === "plan_approval" || card.kind === "amend_approval") ? this.options.questions?.current(proposalId) : null;
    if (questions && card.subject.proposalHash !== questions.hash) { this.schedule(); return; }
    if (questions?.questions.length) {
      card = { ...card, basis: { ...card.basis, lines: [...card.basis.lines, ...questions.questions.map((question, i) => `질문 ${i + 1}. ${question.text}`)] },
        choices: [...card.choices, ...questions.questions.map((question, i) => ({ id: `plan-question:${question.id}`, label: `질문 ${i + 1}에 답하기`, effect: "답을 적어 새 판에 남깁니다.", widens: false, outward: false, text: true }))] };
    }
    const store = this.options.store;
    const id = this.rowKey(binding.id, card.id, card.revision);
    const tried = this.tries.get(id) ?? 0;
    if (tried >= SEND_TRIES) return;
    const where = await this.where(binding, adapter, card);
    if (card.subject.runId && this.options.resultDelivery && !await this.options.resultDelivery.canUsePlace(binding, adapter, where.to)) return;
    const made = cardParts(card, where.header, this.screenLink(card.id));
    const limit = binding.kind === "slack" ? 3000 : adapter.limits.text;
    const file = made.text.length > limit ? this.file(card, made.text) : null;
    // Slack: in the run's thread, the first part also shown in the conversation (its buttons stay with the whole card).
    const to: MessagePlace = binding.kind === "slack" && where.runThread ? { ...where.to, thread: where.runThread, broadcast: true } : where.to;
    const key = `mcard:${binding.id}:${card.id}:${card.revision}${again || tried ? `:${this.now()}.${this.seq++}` : ""}`;
    const messageId = await reach.say(binding.id, key, { text: made.text, marks: made.marks, plain: true, buttons: this.buttonsOf(card), to, ...(file ? { files: [file] } : {}) });
    if (!messageId) {
      const state = reach.sent(key);
      if (state === "unknown" || state === "undeliverable") {
        this.tries.set(id, tried + 1);
        if (state === "undeliverable" && where.key !== "main") this.dropPlace(binding, where);
        reach.audit(binding, "card.unsent", { target: card.id, result: state });
        setTimeout(() => this.schedule(), 200).unref();
      }
      return;
    }
    this.tries.delete(id);
    // 0.5.8 53b: once the person chose 「내가 보낸다」, the body follows as ONE message of its own, exactly as written (a code
    // block on Telegram, plain text on Slack), so it can be copied into the person's own mail or messenger. The card above
    // says what it is; nothing is sent anywhere else.
    if (card.kind === "outward" && card.outward?.phase === "handed" && card.outward.body) {
      const body = card.outward.body;
      await reach.say(binding.id, `${key}:body`, { text: body, marks: [{ type: "pre", offset: 0, length: body.length }], plain: true, to: where.to, silent: true });
      // Review F1: the attachments' CONTENT reaches the messenger only now, after the person chose 「내가 보낸다」 — each file
      // once per (draft, revision, sha256) whatever is pressed later (the outbox key), the gateway's own hashed copy; a
      // file holding what looks like a stored secret never goes (the card says so; the PC hands it over with the warning).
      for (const attached of card.outward.files) {
        if (attached.secret || !attached.sha256) continue;
        await reach.say(binding.id, `mfile:${binding.id}:${card.outward.draftId}:${card.outward.revision}:${attached.sha256}`, { text: `첨부: ${attached.name}`, plain: true, to: where.to, silent: true, files: [{ path: attached.path, name: attached.name, mime: "application/octet-stream" }] });
      }
    }
    const last = partsOfCard(made, limit).at(-1) ?? made;
    const shown: CardShown = {
      ...(questions && proposalId ? { proposal: { id: proposalId, hash: questions.hash } } : {}),
      headline: card.headline, shown: last.text, shownMarks: last.marks, kind: card.kind,
      choices: card.choices.map((choice) => ({ id: choice.id, label: choice.label, ...(choice.text ? { text: true } : {}) })),
      runId: card.subject.runId ?? null, workId: card.subject.workId ?? null, expertId: card.subject.expertId ?? null,
    };
    store.addCard({ bindingId: binding.id, cardId: card.id, revision: card.revision, messageId, chatId: where.chatId, thread: to.thread ?? null, placeKey: where.key, at: this.now(), card: shown });
    if (where.key !== "main") store.setLast(binding.id, where.key, messageId);
    reach.audit(binding, again ? "card.resent" : "card.sent", { target: card.id, result: card.kind });
  }

  /**
   * 51g (rule 16): what the PC offers beside the card's choices, the messenger offers too — 「질문을 바꾼다」 on the repeat
   * guard and on a step failed three times (card-build.ts `reframeOffered`, the PC's rule). It is shown and pressed like a
   * choice, but it is not one: `button` calls the creator back and the card keeps waiting (its revision is the card's).
   */
  private withReframe(card: PersonCard): PersonCard {
    if (!this.options.cards.reframes || !this.options.cards.reframeFrom || !reframeOffered(card)) return card;
    return { ...card, choices: [...card.choices, { id: REFRAME_CHOICE, label: REFRAME_LABEL, effect: REFRAME_EFFECT, widens: false, outward: false }] };
  }

  /** A place whose messages the messenger refuses for good (a deleted topic, an archived or deleted channel): made anew. */
  private dropPlace(binding: Binding, where: Where) {
    const store = this.options.store;
    store.deletePlace(binding.id, where.key);
    for (const row of store.placesOf(binding.id)) if (row.kind === "thread" && row.chatId === where.chatId && where.chatId !== binding.chatId) store.deletePlace(binding.id, row.key);
    this.reach?.audit(binding, "place.gone", { target: where.key });
  }

  /** A long card also as a Markdown file (the plan, a hand-over, a draft): the whole card as the person reads it. */
  private file(card: PersonCard, whole: string) {
    if (!this.options.dataDir) return null;
    try {
      const dir = join(this.options.dataDir, "channels", "cards");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `${card.kind}-${card.revision.slice(0, 12)}.md`);
      writeFileSync(path, `${whole}\n`, { mode: 0o600 });
      const name = card.kind === "plan_approval" ? "작전지도-카드.md" : "카드-근거.md";
      return { path, name, mime: "text/markdown" };
    } catch (error) {
      this.note("card_file_failed", error);
      return null;
    }
  }

  /** Files of cards older than a month go (they were sent; the person has them). */
  private prune() {
    if (!this.options.dataDir) return;
    const dir = join(this.options.dataDir, "channels", "cards");
    try {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (this.now() - statSync(path).mtimeMs > 30 * DAY) rmSync(path, { force: true });
      }
    } catch { /* No folder yet. */ }
  }

  private placeOfRow(binding: Binding, row: CardMessageRow): MessagePlace {
    return { ...(row.chatId !== binding.chatId ? { chatId: row.chatId } : {}), ...(row.thread ? { thread: row.thread } : {}) };
  }

  /**
   * The message shown with a line instead of its buttons. Finding 8: closed only when the edit happened ("ok") or the
   * messenger no longer allows it ("closed": a new message says it); a failed edit is tried again at the next look, and
   * after EDIT_TRIES a new message says it.
   */
  private async closeMessage(binding: Binding, row: CardMessageRow, line: Marked) {
    const reach = this.reach!;
    const store = this.options.store;
    const to = this.placeOfRow(binding, row);
    const id = this.rowKey(binding.id, row.cardId, row.revision);
    // A failed edit is tried again no sooner than EDIT_GAP_MS later (wall time: looks come with every change).
    const failed = this.edits.get(id);
    if (failed && Date.now() - failed.at < EDIT_GAP_MS) return;
    this.channelsRetire(binding, row.messageId);
    const done = await reach.update(binding.id, row.messageId, { text: line.text, marks: line.marks, plain: true, to });
    if (done === "failed") {
      const count = (failed?.count ?? 0) + 1;
      this.edits.set(id, { count, at: Date.now() });
      if (count < EDIT_TRIES) { setTimeout(() => this.schedule(), EDIT_GAP_MS + 50).unref(); return; }
    }
    this.edits.delete(id);
    if (done !== "ok") await reach.say(binding.id, `mclosed:${binding.id}:${row.cardId}:${row.revision}:${this.seq++}`, { text: line.text, marks: line.marks, plain: true, to });
    store.closeCard(binding.id, row.cardId, row.revision, line.text);
  }

  /** The old message's buttons retire with it (a press on them would only answer 바뀌었습니다 anyway). */
  private channelsRetire(binding: Binding, messageId: string) {
    this.options.retire?.(binding.id, messageId, this.now());
  }

  /**
   * The card's message again with fresh buttons (a press that did not decide: waiting for words, a decision that threw, a
   * press a restart cut off). Finding 8: when the edit does not happen, the card goes as a NEW message with live buttons
   * (never a message with only dead buttons as the only copy).
   */
  private async reshow(binding: Binding, row: CardMessageRow | null) {
    if (!row || row.state !== "open") return;
    const reach = this.reach!;
    const to = this.placeOfRow(binding, row);
    const message = { text: row.card.shown, marks: row.card.shownMarks ?? [], plain: true, buttons: this.buttonsOf({ id: row.cardId, revision: row.revision, choices: row.card.choices }), to };
    if (await reach.update(binding.id, row.messageId, message) === "ok") return;
    const messageId = await reach.say(binding.id, `mreshow:${binding.id}:${row.cardId}:${row.revision}:${this.now()}.${this.seq++}`, message);
    if (messageId) this.options.store.moveCard(binding.id, row.cardId, row.revision, messageId);
  }

  // ── places ────────────────────────────────────────────────────────────────────────────────

  private destination(binding: Binding, origin: RunOrigin): MessagePlace {
    const thread = this.options.resultDelivery?.dmThread(binding.id, origin.runId);
    return thread ? { chatId: binding.chatId, thread } : origin.to;
  }

  private async where(binding: Binding, adapter: ChannelAdapter, card: Pick<PersonCard, "subject">): Promise<Where> {
    const main: Where = { key: "main", title: null, to: {}, header: null, chatId: binding.chatId, thread: null };
    const subject = card.subject;
    const origin = subject.runId ? this.options.store.originOfRun(subject.runId) : null;
    if (origin?.bindingId === binding.id) {
      const to = this.destination(binding, origin);
      return { key: `run:${origin.runId}`, title: subject.run ?? null, header: null, chatId: to.chatId!, thread: to.thread ?? null, to };
    }
    const expertOnly = subject.expertId && !subject.workId;
    const key = subject.workId ? `project:${subject.workId}` : expertOnly ? `expert:${subject.expertId}` : null;
    if (!key) return main;
    const title = oneLine(subject.workId ? (this.options.works().get(subject.workId)?.title ?? subject.work ?? "프로젝트") : `전문가 「${subject.expert ?? this.options.expertName?.(subject.expertId!) ?? "전문가"}」`);
    if (binding.kind === "telegram") return this.telegramPlace(binding, adapter, key, title);
    // Slack: a project's private channel when the app may make one; a thread per run (in that channel or the DM).
    let base: Where = { ...main, key, title };
    if (subject.workId) {
      const channel = await this.slackChannel(binding, adapter, key, title);
      if (channel) base = { ...base, to: { chatId: channel }, chatId: channel };
    }
    if (subject.runId) base = { ...base, runThread: await this.runThread(binding, subject.runId, base, subject.run ?? null, title) };
    return base;
  }

  private topics(adapter: ChannelAdapter): Promise<boolean> {
    const id = `${adapter.kind}:${adapter.botId}`;
    let asked = this.topicsOn.get(id);
    if (!asked) {
      asked = adapter.enableTopics ? adapter.enableTopics().catch(() => false) : Promise.resolve(false);
      this.topicsOn.set(id, asked);
    }
    return asked;
  }

  private async telegramPlace(binding: Binding, adapter: ChannelAdapter, key: string, title: string): Promise<Where> {
    const store = this.options.store;
    let row = store.placeRow(binding.id, key);
    if (!row) {
      const thread = (await this.topics(adapter)) && adapter.createTopic ? await adapter.createTopic({ kind: binding.kind, botId: binding.botId, chatId: binding.chatId, chatType: "dm" }, title) : null;
      row = { bindingId: binding.id, key, kind: thread ? "topic" : "header", chatId: binding.chatId, ref: thread, last: null, title, at: this.now() };
      store.setPlace(row);
      this.reach!.audit(binding, thread ? "place.topic" : "place.header", { target: key });
    }
    if (row.kind === "topic" && row.ref) return { key, title, to: { thread: row.ref }, header: null, chatId: binding.chatId, thread: row.ref };
    // Without topics: the header line and a reply chain to the place's last message.
    return { key, title, to: row.last ? { replyTo: row.last } : {}, header: row.title, chatId: binding.chatId, thread: null };
  }

  private scopes(adapter: ChannelAdapter): Promise<string[] | null> {
    const id = `${adapter.kind}:${adapter.botId}`;
    let read = this.scopesRead.get(id);
    if (!read) {
      read = adapter.readScopes ? adapter.readScopes().catch(() => null) : Promise.resolve(adapter.scopes?.() ?? null);
      this.scopesRead.set(id, read);
    }
    return read;
  }

  /** Forget what was read of the scopes (after 「다시 확인」 at the PC). */
  rescope() { this.scopesRead.clear(); this.schedule(); }

  private async slackChannel(binding: Binding, adapter: ChannelAdapter, key: string, title: string): Promise<string | null> {
    const store = this.options.store;
    const row = store.placeRow(binding.id, key);
    if (row?.kind === "channel") return row.chatId;
    if (row && this.now() - row.at < 300_000) return null;
    const held = await this.scopes(adapter);
    if (!held || !SLACK_CHANNEL_SCOPES.every((scope) => held.includes(scope)) || !adapter.createChannel || !adapter.invite) return null;
    const slug = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    let channel: string | null = row?.ref ?? null;
    for (let attempt = 0; attempt < 3 && !channel; attempt += 1) channel = await adapter.createChannel(`wb-${slug || "project"}-${randomBytes(3).toString("hex")}`);
    const invited = channel ? await adapter.invite(channel, binding.userId) : false;
    if (!channel || !invited) {
      store.setPlace({ bindingId: binding.id, key, kind: "header", chatId: binding.chatId, ref: channel, last: null, title, at: this.now() });
      this.reach!.audit(binding, "place.channel", { target: key, result: channel ? "not_invited" : "refused" });
      return null;
    }
    store.setPlace({ bindingId: binding.id, key, kind: "channel", chatId: channel, ref: null, last: null, title, at: this.now() });
    this.reach!.audit(binding, "place.channel", { target: key, result: "made" });
    await this.reach!.say(binding.id, `mchannel:${binding.id}:${key}:${channel}`, { text: `「${title}」 프로젝트의 자리입니다. 이 채널의 카드는 이 프로젝트의 것이고, 일감마다 스레드가 하나씩 생깁니다. 스레드에서 「멈춤」 · 「이어」라고 보내면 그 일감을 멈추거나 이어 가고, 「멈춰」는 언제나 하던 일을 멈춥니다. 「지금」은 지금 판입니다. 「내일까지 알림 미루기」로 이 프로젝트의 알림을 미룰 수 있습니다.`, plain: true, to: { chatId: channel } });
    return channel;
  }

  private async runThread(binding: Binding, runId: string, base: Where, runTitle: string | null, project: string): Promise<string | null> {
    const store = this.options.store;
    const key = `run:${runId}`;
    const row = store.placeRow(binding.id, key);
    if (row?.ref && row.chatId === base.chatId) return row.ref;
    const title = oneLine(runTitle ?? this.options.runs().find((run) => run.id === runId)?.title ?? "일감");
    const ts = await this.reach!.say(binding.id, `mrun:${binding.id}:${runId}:${base.chatId}:${row ? this.seq++ : 0}`, { text: `「${project}」 일감 「${title}」\n이 스레드에서 이 일감의 카드를 정하고, 「멈춤」 · 「이어」라고 보내면 이 일감을 멈추거나 이어 갑니다. 「멈춰」는 언제나 하던 일을 멈춥니다.`, plain: true, to: base.to, ...(base.chatId !== binding.chatId && this.options.resultDelivery ? { privateRecipient: binding.userId } : {}) });
    if (!ts) return null;
    store.setPlace({ bindingId: binding.id, key, kind: "thread", chatId: base.chatId, ref: ts, last: null, title, at: this.now() });
    return ts;
  }

  /** Where a line said in a place belongs: the place row, and the card it answers (a reply, a card's thread). */
  private placeOfLine(binding: Binding, event: Extract<Inbound, { type: "message" }>): { place: PlaceRow | null; card: CardMessageRow | null } {
    const store = this.options.store;
    const chatId = event.chat.chatId;
    let card: CardMessageRow | null = null;
    let place: PlaceRow | null = null;
    if (event.replyTo) card = store.byMessage(binding.id, event.replyTo, chatId);
    if (event.thread) {
      place = store.placeByRef(binding.id, event.thread, chatId);
      card ??= store.byMessage(binding.id, event.thread, chatId);
    }
    if (!place && chatId !== binding.chatId) place = store.channelPlace(chatId);
    if (!place && card) place = store.placeRow(binding.id, card.card.runId ? `run:${card.card.runId}` : card.placeKey) ?? store.placeRow(binding.id, card.placeKey);
    const parent = event.replyTo ?? (binding.kind === "slack" ? event.thread : undefined);
    const fileRun = parent ? this.options.resultDelivery?.runForReply(binding.id, chatId, parent) : null;
    const notice = event.replyTo ? this.options.handStore?.byMessage(binding.id, event.replyTo) : null;
    const replyRun = fileRun ?? (notice?.chatId === chatId ? notice.runId : null) ?? (card?.chatId === chatId ? card.card.runId : null);
    const origin = replyRun ? store.originOfRun(replyRun) : store.originAt(binding.id, chatId, event.thread, event.replyTo);
    const recovered = origin && chatId === binding.chatId && parent && this.options.resultDelivery?.dmThread(binding.id, origin.runId) === parent;
    if (origin?.bindingId === binding.id && (origin.to.chatId === chatId || recovered)) {
      place = { bindingId: binding.id, key: `run:${origin.runId}`, kind: binding.kind === "slack" ? "thread" : origin.to.thread ? "topic" : "header",
        chatId, ref: recovered ? parent : origin.to.thread ?? null, last: recovered ? null : origin.to.replyTo ?? null, title: "", at: 0 };
    }
    return { place, card };
  }

  /**
   * Where another module sends something of an expert, a project or a run in this chat (made when first needed, as for
   * a card): the place to pass as `Message.to`, or null (the DM's main line). 52a's invitations use it.
   */
  async placeTarget(bindingId: string, target: PlaceTarget): Promise<MessagePlace | null> {
    const reach = this.reach;
    const binding = reach?.binding(bindingId) ?? null;
    const adapter = binding && reach ? reach.adapterOf(binding) : null;
    if (!binding || !adapter || !this.active(binding)) return null;
    const run = target.kind === "run" ? this.options.runs().find((entry) => entry.id === target.runId) ?? null : null;
    const workId = target.kind === "project" ? target.workId : run?.workId ?? null;
    const subject = target.kind === "expert" ? { workId: null, work: null, expertId: target.expertId } : { workId, work: workId ? this.options.works().get(workId)?.title ?? null : null, ...(run ? { runId: run.id, run: run.title } : {}) };
    const where = await this.where(binding, adapter, { subject } as PersonCard);
    const to: MessagePlace = binding.kind === "slack" && where.runThread ? { ...where.to, thread: where.runThread } : where.to;
    return Object.keys(to).length ? to : null;
  }

  // ── the extension's hooks ─────────────────────────────────────────────────────────────────

  placeOf(chat: ChatRef): Binding | null {
    const row = this.options.store.channelPlace(chat.chatId);
    if (!row || !this.reach) return null;
    const binding = this.reach.binding(row.bindingId);
    return binding && binding.kind === chat.kind && binding.botId === chat.botId && !binding.revokedAt ? binding : null;
  }

  placeFor(binding: Binding, sessionId: string): MessagePlace | null {
    const expertId = this.options.expertOfSession?.(sessionId);
    if (!expertId || binding.kind !== "telegram") return null;
    const row = this.options.store.placeRow(binding.id, `expert:${expertId}`);
    return row?.kind === "topic" && row.ref ? { thread: row.ref } : null;
  }

  async paired() { this.schedule(); }
  async reopened() { this.schedule(); }

  async home(adapter: ChannelAdapter, binding: Binding) {
    if (binding.kind !== "slack" || this.options.level(binding.kind) === "off") return;
    const store = this.options.store;
    if (!store.placeRow(binding.id, "home")) {
      store.setPlace({ bindingId: binding.id, key: "home", kind: "header", chatId: binding.chatId, ref: "on", last: null, title: "홈 탭", at: this.now() });
      this.reach?.audit(binding, "board.home", { result: "on" });
    }
    await this.serial(async () => {
      const list = await this.options.cards.list();
      await this.board(binding, adapter, { ...list, cards: this.visibleCards(binding, list) }, true);
    });
  }

  /**
   * The stop word said in a place (finding 1; core.ts calls this after the chat's own stop, at every level and gate):
   * the place's runs are paused, an expert's conversation is interrupted. Null when the line is not in a place of ours.
   */
  async stopIn(_adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>): Promise<string | null> {
    const { place, card } = this.placeOfLine(binding, event);
    const key = place?.key ?? (card ? (card.card.runId ? `run:${card.card.runId}` : card.placeKey) : null);
    if (!key) return null;
    if (key.startsWith("expert:")) {
      const expertId = key.slice("expert:".length);
      const name = this.options.expertName?.(expertId) ?? "전문가";
      const fresh = this.reach?.binding(binding.id) ?? binding;
      const sessions = [this.options.expertDesk?.(expertId) ?? null, fresh.pointerSessionId && this.options.expertOfSession?.(fresh.pointerSessionId) === expertId ? fresh.pointerSessionId : null].filter((id): id is string => Boolean(id));
      let stopped = false;
      for (const sessionId of new Set(sessions)) stopped = (await this.options.interrupt?.(sessionId).catch(() => false)) || stopped;
      this.reach?.audit(binding, "stop", { target: key, result: stopped ? "stopped" : "idle" });
      return stopped ? `전문가 「${oneLine(name)}」의 대화를 멈췄습니다.` : `전문가 「${oneLine(name)}」의 대화에서 지금 멈출 일이 없습니다.`;
    }
    const live = this.options.runs().filter((run) => run.state !== "done" && run.state !== "cancelled" && !run.paused);
    const runs = key.startsWith("run:") ? live.filter((run) => run.id === key.slice(4)) : key.startsWith("project:") ? live.filter((run) => run.workId === key.slice(8)) : [];
    if (!runs.length) return "여기서 멈출 일감이 없습니다(이미 멈췄거나 끝났습니다).";
    const lines: string[] = [];
    for (const run of runs) {
      try {
        const view = await this.options.cards.pauseFrom(placeLabel(binding.kind), run.id);
        this.reach?.audit(binding, "run.paused", { target: run.id });
        lines.push(runs.length > 1 ? `「${oneLine(run.title)}」 ${view.pause?.line ?? "멈췄습니다."}` : (view.pause?.line ?? "멈췄습니다."));
      } catch (error) {
        lines.push(`「${oneLine(run.title)}」: ${errorLine(error)}`);
      }
    }
    this.schedule();
    return lines.join("\n");
  }

  /**
   * Finding 7: a press of a card button that was already used, but its decision never happened (a restart between the
   * press and the decision, a decision that threw): the card is shown again with live buttons — never 「이미 처리됨」.
   */
  async pressedBefore(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (row.kind !== "card") return false;
    let data: CardButton;
    try { data = JSON.parse(row.data ?? "{}") as CardButton; } catch { return false; }
    if (this.options.store.lastDecision(data.c)?.revision === data.r) return false;
    const shownRow = this.options.store.cardRow(binding.id, data.c, data.r);
    await adapter.ackButton(event.ackHandle, shownRow?.state === "open" ? "다시 눌러 주세요" : CARD_CHANGED).catch(() => undefined);
    if (shownRow?.state === "open") await this.serial(() => this.reshow(binding, shownRow));
    return true;
  }

  async button(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    if (row.kind === TEAM_ACCESS_KIND.local || row.kind === TEAM_ACCESS_KIND.plan) return this.teamAccessPress(adapter, binding, event, row);
    if (row.kind !== "card") return false;
    const ack = (note?: string) => adapter.ackButton(event.ackHandle, note).catch(() => undefined);
    let data: CardButton;
    try { data = JSON.parse(row.data ?? "{}") as CardButton; } catch { await ack(CARD_CHANGED); return true; }
    if (typeof data.c !== "string" || typeof data.o !== "string" || typeof data.r !== "string") { await ack(CARD_CHANGED); return true; }
    const reach = this.reach!;
    const shownRow = this.options.store.cardRow(binding.id, data.c, data.r);
    const to: MessagePlace = shownRow ? this.placeOfRow(binding, shownRow) : {};
    const say = (text: string, part = "0") => reach.say(binding.id, `mreply:${binding.id}:${event.eventId}:${part}`, { text, to, plain: true });
    // The level was checked by the core before the press was used (one rule: contracts `messengerMay`); checked again.
    const level = this.options.level(binding.kind);
    if (!allowedAt(level, data.o)) {
      reach.audit(binding, "refused", { target: data.c, result: `level:${level}:${data.o}` });
      await ack(level === "off" ? "메신저 지휘가 꺼져 있습니다" : "PC에서 정해 주세요");
      await say(whereToDecide(level, binding.kind));
      await this.serial(() => this.reshow(binding, shownRow));
      return true;
    }
    if (data.o === REFRAME_CHOICE && this.options.cards.reframeFrom) {
      // 51g: the creator called back from here; nothing on the card is decided — its buttons come back.
      try {
        const line = await this.options.cards.reframeFrom(placeLabel(binding.kind), data.c);
        reach.audit(binding, "card.reframe", { target: data.c });
        await ack("크리에이터를 불렀습니다");
        await say(line);
      } catch (error) {
        const changed = error instanceof HttpError && error.status === 409;
        reach.audit(binding, "refused", { target: data.c, result: changed ? "card_changed" : error instanceof HttpError ? error.code : "failed" });
        if (!(error instanceof HttpError)) this.note("card_reframe_failed", error);
        await ack(changed ? CARD_CHANGED : errorLine(error));
        if (!changed) await say(errorLine(error));
        if (changed) { this.schedule(); return true; }
      }
      await this.serial(() => this.reshow(binding, shownRow));
      return true;
    }
    const choice = shownRow?.card.choices.find((entry) => entry.id === data.o) ?? null;
    // 0.5.8 53b: 「고쳐서 다시」 on a draft takes its one line the same way (the line goes to the member, never outside).
    if (choice?.text && data.o === "rewrite" && shownRow) {
      this.options.store.awaitReply(binding.id, { cardId: data.c, revision: data.r, until: this.now() + ANSWER_WAIT, chatId: shownRow.chatId, thread: shownRow.thread, messageId: shownRow.messageId, choiceId: "rewrite" });
      await ack("고칠 점을 한 줄로 적어 보내 주세요");
      const promptId = await say(binding.kind === "telegram" ? "팀원에게 보낼 고칠 점을 이 카드가 있는 자리에, 이 카드에 답장으로 또는 바로 다음 줄로 적어 보내 주세요(10분 안에)." : "팀원에게 보낼 고칠 점을 이 카드가 있는 스레드(또는 같은 자리)에 바로 적어 보내 주세요(10분 안에).");
      if (promptId) this.options.store.attachReplyPrompt(binding.id, data.c, data.r, data.o, promptId);
      await this.serial(() => this.reshow(binding, shownRow));
      return true;
    }
    if (choice?.text && (data.o === "answer" || data.o.startsWith("plan-question:")) && shownRow) {
      this.options.store.awaitReply(binding.id, { cardId: data.c, revision: data.r, until: this.now() + ANSWER_WAIT, chatId: shownRow.chatId, thread: shownRow.thread, messageId: shownRow.messageId, choiceId: data.o });
      await ack("답을 적어 보내 주세요");
      const promptId = await say(binding.kind === "telegram" ? "답을 이 카드가 있는 자리에, 이 카드에 답장으로 또는 바로 다음 줄로 적어 보내 주세요(10분 안에). 다른 자리에 쓴 글은 답이 되지 않습니다." : "답을 이 카드가 있는 스레드(또는 같은 자리)에 바로 적어 보내 주세요(10분 안에). 다른 자리에 쓴 글은 답이 되지 않습니다.");
      if (promptId) this.options.store.attachReplyPrompt(binding.id, data.c, data.r, data.o, promptId);
      await this.serial(() => this.reshow(binding, shownRow));
      return true;
    }
    await this.serial(() => this.decide(adapter, binding, event.ackHandle, data.c, data.r, data.o, null, shownRow, say));
    this.schedule();
    return true;
  }

  /** 0.6.4 E3: 「…으로 바꾸기」 under an approval made here (the core checked the level: widening needs 전부). */
  private async teamAccessPress(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "button" }>, row: ButtonRow): Promise<boolean> {
    const ack = (note?: string) => adapter.ackButton(event.ackHandle, note).catch(() => undefined);
    let data: { p?: unknown } = {};
    try { data = JSON.parse(row.data ?? "{}") as { p?: unknown }; } catch { data = {}; }
    if (typeof data.p !== "string" || !this.options.cards.teamAccessFrom) { await ack(CARD_CHANGED); return true; }
    const local = row.kind === TEAM_ACCESS_KIND.local;
    try {
      const line = await this.options.cards.teamAccessFrom(placeLabel(binding.kind), data.p, local);
      this.reach?.audit(binding, "team.access", { target: data.p, result: local ? "local" : "plan" });
      await ack("바꿨습니다");
      await this.reach?.reply(binding.id, `team-access:${event.eventId}`, line);
    } catch (error) {
      await ack(errorLine(error).slice(0, 180));
      await this.reach?.reply(binding.id, `team-access:${event.eventId}`, errorLine(error));
    }
    return true;
  }

  /** The line of an approval made here, with the one button that changes the team's access the other way (0.6.4 E3). */
  private approvalWithAccess(shownRow: CardMessageRow | null, decision: CardDecision): ChannelMessage | null {
    // A plan's card is `plan:<proposal id>` (bots/card-build.ts planCard).
    const proposalId = shownRow?.card.kind === "plan_approval" && decision.cardId.startsWith("plan:") ? decision.cardId.slice(5) : null;
    if (!proposalId || decision.choiceId !== "approve" || !decision.line.includes("접근 방식: ") || !this.options.cards.teamAccessFrom) return null;
    const local = decision.line.includes(`접근 방식: ${TEAM_ACCESS_LABEL.local}`);
    const kind = local ? TEAM_ACCESS_KIND.plan : TEAM_ACCESS_KIND.local;
    return { text: decision.line, buttons: [[{ label: `${teamAccessTo(!local)} 바꾸기`, kind, set: `team-access:${proposalId}`, ttl: BUTTON_TTL, data: { p: proposalId } }]] };
  }

  /** One decision through THE function, the place being the adapter's own kind; the message edited to what was decided. */
  private async decide(adapter: ChannelAdapter, binding: Binding, ackHandle: string | null, cardId: string, revision: string, choiceId: string, text: string | null, shownRow: CardMessageRow | null, say: (text: string) => Promise<unknown>) {
    const ack = (note?: string) => (ackHandle ? adapter.ackButton(ackHandle, note).catch(() => undefined) : Promise.resolve());
    try {
      if (choiceId.startsWith("plan-question:")) {
        const proposal = shownRow?.card.proposal;
        const current = (await this.options.cards.list()).cards.find((candidate) => candidate.id === cardId);
        if (!proposal || !text || !this.options.questions || current?.revision !== revision || !shownRow?.card.choices.some((choice) => choice.id === choiceId)) throw new HttpError(409, "card_changed", CARD_CHANGED);
        this.options.questions.answer(proposal.id, choiceId.slice("plan-question:".length), text, proposal.hash, placeLabel(binding.kind));
        await say("답을 새 판에 남겼습니다. 다음 판단은 새 카드에서 이어집니다.");
        this.schedule();
        return;
      }
      const decision = await this.options.cards.decideFrom(placeLabel(binding.kind), cardId, { choiceId, revision, ...(text ? { text } : {}) });
      this.reach!.audit(binding, "card.decided", { target: cardId, result: decision.again ? `again:${decision.choiceId}` : decision.choiceId });
      await ack(decision.again ? "이미 정한 카드입니다" : "정했습니다");
      const access = decision.again ? null : this.approvalWithAccess(shownRow, decision);
      if (access && this.reach) await this.reach.say(binding.id, `team-access-line:${decision.cardId}:${decision.revision}:${binding.id}`, { ...access, ...(shownRow ? { to: this.placeOfRow(binding, shownRow) } : {}) });
      else if (!ackHandle) await say(decision.line);
      if (shownRow && shownRow.state === "open" && shownRow.revision === decision.revision) {
        const choice = shownRow.card.choices.find((entry) => entry.id === decision.choiceId);
        await this.closeMessage(binding, shownRow, decidedLine(shownRow.card.headline, choice ? buttonLabel(choice) : decision.choiceId, decision.place, decision.at));
      }
    } catch (error) {
      const changed = error instanceof HttpError && error.status === 409;
      this.reach!.audit(binding, "refused", { target: cardId, result: changed ? "card_changed" : error instanceof HttpError ? error.code : "failed" });
      if (!(error instanceof HttpError)) this.note("card_decide_failed", error);
      if (ackHandle) await ack(changed ? CARD_CHANGED : errorLine(error));
      else await say(changed ? CARD_CHANGED : errorLine(error));
      // Not decided and not changed (a choice that needs text, a gateway refusal, a throw): the buttons come back (finding 7).
      if (!changed) await this.reshow(binding, shownRow);
    }
  }

  /** Whether a line was said where the awaited card is (finding 10): its own place, or as a reply to it. */
  private async answerFromPlace(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, line: string, reply: (text: string, part?: string) => Promise<unknown>, level: MessengerCommand) {
    if (!line || event.files.length) return false;
    const rows = this.options.store.pendingReplies(binding.id, event.chat.chatId, this.now());
    const direct = event.replyTo ?? event.thread;
    const exact = direct ? rows.filter(row => row.messageId === direct || row.promptId === direct) : [];
    const selected = /^#(\d+)\s+([\s\S]+)$/u.exec(line);
    const matches = exact.length || (event.replyTo && !selected) ? exact : rows.filter(row => row.thread === (event.thread ?? null));
    if (!matches.length) {
      if (!selected) return false;
      await reply("이 자리에서 기다리는 항목이 없습니다. 카드에서 답할 질문을 다시 골라 주세요.");
      return true;
    }
    const pending = selected ? matches.find(row => row.id === Number(selected[1])) : matches.length === 1 ? matches[0] : null;
    if (!pending) {
      const choices = matches.map(row => {
        const card = this.options.store.cardRow(binding.id, row.cardId, row.revision)?.card;
        const choice = card?.choices.find(item => item.id === row.choiceId)?.label ?? row.choiceId;
        return `#${row.id} ${card?.headline ?? ""} · ${choice}`;
      });
      await reply(["답할 항목의 번호 뒤에 내용을 적어 주세요.", ...choices].join("\n"));
      return true;
    }
    return this.answerPending(adapter, binding, pending, selected?.[2]?.trim() ?? line, reply, level);
  }

  private async startTeam(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, workId: string, line: string, reply: (text: string) => Promise<unknown>) {
    try {
      const thread = binding.kind === "slack" ? event.thread ?? event.messageId : event.thread;
      const replyTo = binding.kind === "telegram" ? event.messageId ?? event.replyTo : undefined;
      const to = { chatId: event.chat.chatId, ...(thread ? { thread } : {}), ...(replyTo ? { replyTo } : {}) };
      if (this.options.resultDelivery && !await this.options.resultDelivery.canUsePlace(binding, adapter, to)) {
        await reply("팀 일감은 본인과 봇만 있는 비공개 채널이나 연결한 개인 DM에서 맡겨 주세요.");
        return;
      }
      const started = this.options.store.startRequest(binding.id, event.eventId, workId, to, () => this.options.request!(workId, line, placeLabel(binding.kind)));
      await this.reach!.say(binding.id, `team-request:${binding.id}:${event.eventId}`, { text: started.receipt, to: started.to });
      this.schedule();
    } catch (error) { await reply(errorLine(error)); }
  }

  /** A line of the DM's main line (after the core's own words): 지금, 멈춤/이어 with a run named, an awaited answer. */
  async message(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    if (event.forwarded || event.files.length) return false;
    const level = this.options.level(binding.kind);
    if (level === "off") return false;
    const line = event.text.trim();
    if (line === "모든 알림 내일까지 미루기" && this.options.snooze) {
      if (!messengerMay(level, "card", "snooze")) await reply(whereToDecide(level, binding.kind));
      else { this.options.snooze.tomorrow(null); await reply("내일까지 모든 프로젝트의 알림을 미뤘습니다. 승인과 질문은 계속 열려 있습니다."); }
      return true;
    }
    if (await this.answerFromPlace(adapter, binding, event, line, reply, level)) return true;
    if (this.options.teams && this.options.request) {
      const named = /^팀\s+(.+?)[：:]\s*(.+)$/su.exec(line);
      if (line === "팀 목록" || named) {
        const teams = this.options.teams();
        const label = (team: { workId: string; title: string }) => teams.filter((item) => item.title === team.title).length > 1 ? `${team.title} [${team.workId}]` : team.title;
        if (!named) await reply(teams.length ? ["승인한 팀", ...teams.map(label), "팀 프로젝트명: 맡길 일을 적어 주세요."].join("\n") : "승인한 팀이 없습니다.");
        else if (!messengerMay(level, "answer")) await reply(whereToDecide(level, binding.kind));
        else {
          const found = teams.find((team) => label(team) === named[1]!.trim());
          if (found) await this.startTeam(adapter, binding, event, found.workId, named[2]!.trim(), reply);
          else await reply("팀 목록에서 프로젝트 이름을 확인해 주세요.");
        }
        return true;
      }
    }
    return this.words(adapter, binding, line, null, reply, level, false);
  }

  /** A line said inside a place (a topic, a thread, a reply, a project channel). The chat's own words go on to the core. */
  async placed(adapter: ChannelAdapter, binding: Binding, event: Extract<Inbound, { type: "message" }>, reply: (text: string, part?: string) => Promise<unknown>): Promise<boolean> {
    const { place, card } = this.placeOfLine(binding, event);
    const owned = event.chat.chatId !== binding.chatId;
    const parent = event.thread ?? event.replyTo;
    if (binding.kind === "slack" && !owned && !event.forwarded && parent && event.text.trim() === "결과 받기" && this.options.resultDelivery) {
      if (!messengerMay(this.options.level(binding.kind), "answer")) { await reply(whereToDecide(this.options.level(binding.kind), binding.kind)); return true; }
      const id = this.options.resultDelivery.runForReply(binding.id, binding.chatId, parent);
      const run = this.options.runs().find((entry) => entry.id === id);
      if (run && await this.options.resultDelivery.recoverToDm(binding, adapter, this.reach!, run, parent)) return true;
      await reply("개인 DM에서 결과 보류 안내에 답장해 주세요.");
      return true;
    }
    if (!place && !card && !owned) return false;
    const line = event.text.trim();
    // The chat's everyday words (도움말, 상태, …) are the core's in every place.
    if (!event.files.length && everyday(line)) return false;
    if (event.forwarded) {
      // A forwarded message is never the person's own decision: refused without a word, and recorded.
      this.reach?.audit(binding, "refused", { target: place?.key ?? card?.cardId ?? null, result: "forwarded" });
      return true;
    }
    // An expert's place while the chat talks with that expert (its desk or a talk): the chat's own line goes on to it.
    const expertId = place?.key.startsWith("expert:") ? place.key.slice("expert:".length) : null;
    const fresh = this.reach?.binding(binding.id) ?? binding;
    if (expertId && fresh.pointerSessionId && this.options.expertOfSession?.(fresh.pointerSessionId) === expertId) return false;
    const level = this.options.level(binding.kind);
    if (level === "off") { await reply(whereToDecide("off", binding.kind)); return true; }
    if (!line && !event.files.length) return true;
    if (line === "내일까지 알림 미루기" && this.options.snooze) {
      const runId = place?.key.startsWith("run:") ? place.key.slice(4) : null;
      const workId = place?.key.startsWith("project:") ? place.key.slice(8) : card?.card.workId ?? this.options.runs().find(run => run.id === runId)?.workId;
      if (!workId) await reply("프로젝트의 채널이나 주제에서 보내 주세요.");
      else if (!messengerMay(level, "card", "snooze")) await reply(whereToDecide(level, binding.kind));
      else { this.options.snooze.tomorrow(workId); await reply("내일까지 이 프로젝트의 알림을 미뤘습니다. 승인과 질문은 계속 열려 있습니다."); }
      return true;
    }
    if (!PAUSE_WORDS.has(line) && !RESUME_WORDS.has(line) && !BOARD_WORDS.has(line) && await this.answerFromPlace(adapter, binding, event, line, reply, level)) return true;
    const origin = place?.key.startsWith("run:") ? this.options.store.originOfRun(place.key.slice(4)) : null;
    if (/^PDF\s*다시[.!]?$/iu.test(line)) {
      if (!messengerMay(level, "answer")) { await reply(whereToDecide(level, binding.kind)); return true; }
      const run = origin?.bindingId === binding.id ? this.options.runs().find((entry) => entry.id === origin.runId) : null;
      if (run && this.options.resultDelivery && origin) {
        const count = await this.options.resultDelivery.retry(binding, adapter, this.reach!, run, this.destination(binding, origin), event.eventId);
        if (count === 0) await reply("이 일감에 다시 변환할 PDF가 없습니다. 전달 여부가 불명확한 파일은 기록에서 확인해 주세요.");
      } else await reply("PDF를 받은 업무 가닥에서 보내 주세요.");
      return true;
    }
    if (await this.words(adapter, binding, line, place, reply, level, true)) return true;
    // 0.5.8 53a (M4): the person's hands — 「내가」, 「이렇게 고쳐서 넘겨」, 「다시: …」.
    const literal = /^(?:\d+단계\s+(?:초판|\d+판)\s+)?수정본[：:]\s*([\s\S]*)$/u.exec(line);
    const hand = this.options.hands ? handWords(line) ?? (literal || (event.files.length && (origin || event.replyTo) && !line) ? { kind: "correct" as const, rest: literal?.[1] ?? "" } : null) : null;
    if (hand) return this.hand(adapter, binding, event, hand, place, card, reply, level);
    // A reply to a member's question card (or in that card's own thread) answers it.
    const question = card?.state === "open" && card.card.kind === "question" && (event.replyTo === card.messageId || event.thread === card.messageId) ? card : null;
    if (question) {
      if (!allowedAt(level, "answer")) { await reply(whereToDecide(level, binding.kind)); return true; }
      await this.serial(() => this.decide(adapter, binding, null, question.cardId, question.revision, "answer", line, question, (text) => reply(text, "answer")));
      this.schedule();
      return true;
    }
    // An expert's place: the person's own request to that expert's desk conversation.
    if (expertId) {
      const desk = this.options.expertDesk?.(expertId) ?? null;
      if (desk && messengerMay(level, "answer")) {
        await this.reach!.continueWith(binding.id, desk, `ch:${binding.kind}:${binding.botId}:mx:${event.eventId}`, line);
        return true;
      }
      await reply(level === "all" ? "이 전문가의 책상 대화를 찾지 못했습니다. PC에서 확인해 주세요." : whereToDecide(level, binding.kind));
      return true;
    }
    // 0.5.8 55b (E1, HC-25): in a project's own place, the line is a request to its approved team (a run of the plan).
    const requestWork = origin?.workId ?? (place?.key.startsWith("project:") ? place.key.slice("project:".length)
      : place?.key.startsWith("run:") ? this.options.runs().find((run) => run.id === place.key.slice(4))?.workId : null);
    if (requestWork && !event.files.length && /^(?:네|넵|확인(?:했(?:어요|습니다)?)?|감사(?:해요|합니다|드립니다)?|고마워(?:요)?|고맙습니다|수고(?:했어요|하셨습니다)|ok(?:ay)?|thanks?(?: you)?|thank you|👍)[\s.!~😊🙏👍]*$/iu.test(line)) return true;
    if (requestWork && this.options.request && !event.files.length) {
      if (!messengerMay(level, "answer")) { await reply(whereToDecide(level, binding.kind)); return true; }
      const explicit = /^새 일감[：:]\s*(.+)$/su.exec(line);
      const related = place?.key.startsWith("run:") ? this.options.runs().find((run) => run.id === place.key.slice(4)) : null;
      // A new top-level line in a Telegram project topic still starts a request. Chat about an old result stays with it.
      const inResult = binding.kind === "slack" || !!event.replyTo || !!card;
      if (related && ["done", "cancelled", "failed"].includes(related.state) && inResult && !explicit) {
        await reply("이 일감은 끝났습니다. 같은 팀에 다시 맡길 때는 ‘새 일감: 맡길 일’을 보내 주세요.");
        return true;
      }
      await this.startTeam(adapter, binding, event, requestWork, explicit?.[1]?.trim() ?? line, reply);
      return true;
    }
    await reply(this.options.hands ? `${PLACE_HELP}\n${HAND_HELP}` : PLACE_HELP);
    return true;
  }

  private async answerPending(adapter: ChannelAdapter, binding: Binding, pending: Pending & { id: number }, line: string, reply: (text: string, part?: string) => Promise<unknown>, level: MessengerCommand): Promise<boolean> {
    const choiceId = pending.choiceId ?? "answer";
    if (!allowedAt(level, choiceId)) { await reply(whereToDecide(level, binding.kind)); return true; }
    if (!this.options.store.takeReply(binding.id, pending.id)) return true;
    const row = this.options.store.cardRow(binding.id, pending.cardId, pending.revision);
    await this.serial(() => this.decide(adapter, binding, null, pending.cardId, pending.revision, choiceId, line, row, (text) => reply(text, "answer")));
    this.schedule();
    return true;
  }

  /** 지금 · 멈춤 · 이어 (in a place: its runs; on the DM's main line: only with a run named, or 이어 with exactly one paused). */
  private async words(adapter: ChannelAdapter, binding: Binding, line: string, place: PlaceRow | null, reply: (text: string, part?: string) => Promise<unknown>, level: MessengerCommand, inPlace: boolean): Promise<boolean> {
    if (BOARD_WORDS.has(line)) {
      await this.serial(async () => {
        const list = await this.options.cards.list();
        await this.board(binding, adapter, { ...list, cards: this.visibleCards(binding, list) }, true);
      });
      return true;
    }
    const pause = [...PAUSE_WORDS].find((word) => line === word || line.startsWith(`${word} `));
    const resume = [...RESUME_WORDS].find((word) => line === word || line.startsWith(`${word} `));
    const word = pause ?? resume;
    if (!word) return false;
    const named = line.slice(word.length).trim().replace(/^「(.*)」$/, "$1");
    const live = this.options.runs().filter((run) => run.state !== "done" && run.state !== "cancelled");
    let scope = live;
    if (place?.key.startsWith("run:")) scope = live.filter((run) => run.id === place.key.slice(4));
    else if (place?.key.startsWith("project:")) scope = live.filter((run) => run.workId === place.key.slice(8));
    else if (inPlace && place) scope = [];
    if (named) scope = scope.filter((run) => run.title === named || run.title.includes(named));
    scope = scope.filter((run) => (pause ? !run.paused : Boolean(run.paused)));
    // On the DM's main line a bare word is not taken unless exactly one run fits 이어 (멈춰 alone is the chat's own stop).
    if (!inPlace && !named && (pause || scope.length !== 1)) return false;
    if (!inPlace && named && !scope.length) return false;
    if (!messengerMay(level, pause ? "pause" : "resume")) { await reply(whereToDecide(level, binding.kind)); return true; }
    if (!scope.length) { await reply(pause ? "여기서 멈출 일감이 없습니다(이미 멈췄거나 끝났습니다)." : "여기서 이어 갈 멈춘 일감이 없습니다."); return true; }
    if (scope.length > 1) { await reply(`일감이 ${scope.length}개 있습니다: ${scope.map((run) => `「${oneLine(run.title)}」`).join(", ")}. 「${word} 일감 이름」으로 하나를 골라 주세요.`); return true; }
    const run = scope[0]!;
    try {
      const view = pause ? await this.options.cards.pauseFrom(placeLabel(binding.kind), run.id) : await this.options.cards.resumeFrom(placeLabel(binding.kind), run.id);
      this.reach!.audit(binding, pause ? "run.paused" : "run.resumed", { target: run.id });
      const entry = view.journal.at(-1);
      await reply(pause ? (view.pause?.line ?? "멈췄습니다.") : `이어 갑니다: 「${oneLine(run.title)}」${entry?.decision ? ` · ${entry.decision}` : ""}`);
    } catch (error) {
      await reply(errorLine(error));
    }
    this.schedule();
    return true;
  }

  // ── 지금 판 ───────────────────────────────────────────────────────────────────────────────

  private async board(binding: Binding, adapter: ChannelAdapter, source: CardsList, force: boolean) {
    const list = { ...source, passages: source.passages.filter(passage => this.visibleRun(binding, passage.subject.runId)
      && (force || !this.options.snooze?.until(passage.subject.workId))) };
    const reach = this.reach!;
    const store = this.options.store;
    const rows = store.board(binding.id);
    const empty = !list.cards.length && !list.passages.length;
    // Slack with its Home tab shown once: the Home tab is the board; the DM board says where it went.
    if (binding.kind === "slack" && store.placeRow(binding.id, "home")) {
      const published = adapter.publishHome ? await adapter.publishHome(binding.userId, boardBlocks(list)) : false;
      if (published) {
        for (const row of rows) await reach.update(binding.id, row.messageId, { text: "지금 판은 앱의 홈 탭으로 옮겼습니다. 「지금」이라고 보내면 홈 탭을 새로 그립니다.", plain: true });
        if (rows.length) store.clearBoard(binding.id);
        return;
      }
    }
    // Nothing waits and no board was ever sent: nothing is said (no message only to say "nothing").
    if (!force && !rows.length && empty) return;
    const limit = binding.kind === "slack" ? 3000 : adapter.limits.text;
    const parts = boardText(list, limit);
    const now = this.now();
    if (force || !rows.length) return this.newBoard(binding, adapter, parts, now);
    if (parts.length === rows.length && parts.every((part, index) => rows[index]!.text === part.text)) return;
    const gap = this.options.boardGapMs ?? adapter.limits.minEditGapMs;
    const last = this.boardAt.get(binding.id) ?? 0;
    if (now - last < gap) {
      if (!this.boardTimers.has(binding.id)) this.boardTimers.set(binding.id, setTimeout(() => { this.boardTimers.delete(binding.id); this.schedule(); }, gap - (now - last)));
      return;
    }
    this.boardAt.set(binding.id, now);
    for (const [index, part] of parts.entries()) {
      const row = rows[index];
      if (!row) {
        const id = await reach.say(binding.id, `mboard:${binding.id}:${now}:${this.boardSeq++}:${index}`, { text: part.text, marks: part.marks, plain: true, silent: true });
        if (id) store.setBoard({ bindingId: binding.id, part: index, messageId: id, text: part.text, chatId: binding.chatId, at: now });
        continue;
      }
      if (row.text === part.text) continue;
      const done = await reach.update(binding.id, row.messageId, { text: part.text, marks: part.marks, plain: true });
      if (done === "closed") return this.newBoard(binding, adapter, parts, now);
      if (done === "ok") store.setBoard({ ...row, text: part.text, at: now });
    }
    for (const row of rows.slice(parts.length)) {
      await reach.update(binding.id, row.messageId, { text: "(지금 판은 위 메시지에서 끝납니다.)", plain: true });
    }
    if (rows.length > parts.length) {
      store.clearBoard(binding.id);
      for (const [index, part] of parts.entries()) store.setBoard({ bindingId: binding.id, part: index, messageId: rows[index]!.messageId, text: part.text, chatId: binding.chatId, at: now });
    }
  }

  private async newBoard(binding: Binding, adapter: ChannelAdapter, parts: Marked[], now: number) {
    const reach = this.reach!;
    const store = this.options.store;
    store.clearBoard(binding.id);
    this.boardAt.set(binding.id, now);
    for (const [index, part] of parts.entries()) {
      const id = await reach.say(binding.id, `mboard:${binding.id}:${now}:${this.boardSeq++}:${index}`, { text: part.text, marks: part.marks, plain: true, silent: true });
      if (!id) return;
      store.setBoard({ bindingId: binding.id, part: index, messageId: id, text: part.text, chatId: binding.chatId, at: now });
      if (index === 0) await adapter.pin?.({ kind: binding.kind, botId: binding.botId, chatId: binding.chatId, chatType: "dm" }, id).catch(() => false);
    }
    reach.audit(binding, "board.sent", { result: String(parts.length) });
  }
}
