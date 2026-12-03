import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import {
  TALK_FREQUENCIES, TALK_FREQUENCY_LABEL,
  type CreateSessionRequest, type Expert, type ExpertTalkSettings, type ExpertTalkView, type Provider, type RequestActor, type RunSettings, type Session, type Talk,
  type TalkFrequency, type TalkKeptNote, type TalkProjectStart, type TalkThread, type TalkTopic, type TalkTopicOrigin, type TalkUtterance, type TranscriptItem, type WorkbenchEvent, type Work, type WorkflowRun,
} from "@workbench/contracts";
import { writeAtomic } from "../atomic-write.ts";
import { HttpError } from "../errors.ts";
import { localDay, type SaidFirst } from "./attention.ts";
import { cleanText } from "./draft.ts";
import { inertQuote } from "./text-guard.ts";
import { DEFAULT_FREQUENCY, LAPSE_MS, TALK_LIMITS, TalkRefusal, defaultSettings, inviteDecision, lapsed, lookDue, readOffer, threadFileName } from "./talk-rules.ts";
import type { TalkStore } from "./talk-store.ts";
import {
  COFFEE_ENGINE, KEEP_AI_HEADING, KEEP_MINE_HEADING, KEEP_QUESTIONS, NOTE_TEMPLATE_DEFAULT, NOTE_TEMPLATE_FILE, OPENING_ENGINE, TALK_LINES, THREAD_AI_HEADING,
  afterPracticeTopic, blockMaterial, coffeeShown, lookRequest, openingShown, quoteVerbatim, talkInstructions, threadMaterial, threadStarter, topicMaterial,
} from "./talk-text.ts";

// 커피챗 (0.5.8 unit 52a: plan D1 · D2 · D4 · D5, rules 11 · 12 · 14). The gateway never calls a model: it stores what
// an engine offered, decides by rule whether to invite, opens the talk, frames the material, writes the person's notes.
//
//  1. 이야깃거리 — an expert's engine offers a topic (`workbench-bot talk offer`, the expert's conversations only);
//     the gateway keeps it and invites by the person's frequency (talk-rules.ts). An invitation goes to the PC home list
//     always and to the messenger only when the attention number admits it (attention.ts); unanswered, it lapses
//     after three days and is counted nowhere. The gateway also asks the expert for a topic by the frequency (a look in
//     its own read-only conversation), and when the person asks ("지금 이야깃거리 하나").
//  2. 커피챗 — taking a topic (or the person starting one) opens a conversation at the expert's place, marked
//     `Session.expert.talkId`, bound to the talk grant (the broker's read-only rules plus `workbench-bot`: nothing
//     written, run or sent without the person). Each request receives, after the role note and the memory: the dialogue
//     instructions (talk-text.ts), the topic, and the 줄거리 file — as MATERIAL inside a frame its text cannot close.
//  3. 줄거리 — `<expert>/이야기/<subject>.md`, the person's file, protected from engines exactly like the role note
//     (experts.ts `protectedRoots` through `extraRoots`); engines OFFER lines (`workbench-bot talk thread`), the gateway
//     appends them under "AI가 적은 줄"; the screens write it with a revision check.
//  4. 내 말 남기기 — a NEW note (create-only): the person's own requests of the talk, verbatim and in order (never the
//     gateway's own requests, never an engine's text: HC-11); the AI's summary in its own marked part; three empty
//     questions. Into the connected vault's inbox folder when there is one, else the expert's folder.
//  5. 해 보자 — only the person (the route, the messenger's button): the creator starts with the talk as material. An
//     engine asking for it on any tool path gets one line (HC-12). When a run ends that the expert took part in, or
//     that started from one of its talks: ONE topic 「해 보니 어땠나요?」 by rule, through the same invitation rules.

export const TALK_GRANT_HASH = "talk-read:v1";
const TALK_SINCE = "talk.since";
const TALK_DIR = "이야기";
const TICK_MS = 60_000;
const ENDED = new Set<WorkflowRun["state"]>(["done", "failed", "cancelled"]);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const readText = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
const inside = (path: string, root: string) => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

export type TalkDeps = {
  store: TalkStore;
  /** `<data>/experts` (the note template lives here). */
  expertsRoot: string;
  attention: SaidFirst;
  experts: {
    get(id: string): Expert | null;
    list(): Expert[];
    /** The expert's folder (`<data>/experts/<slug>`). */
    folder(expert: Expert): string;
    runSettings(expertId: string, session: Session): RunSettings;
  };
  sessions: () => ReadonlyMap<string, Session>;
  works: () => ReadonlyMap<string, Work>;
  items: (sessionId: string) => TranscriptItem[];
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => Session;
  /** Marks the conversation as this talk's (`Session.expert.talkId`). */
  markTalk: (sessionId: string, talkId: string) => Session;
  /** Binds the conversation to the talk grant of its expert (the broker's read-only rules + workbench-bot); false when it could not. */
  bindTalkGrant: (sessionId: string, expert: Expert) => boolean;
  /** A request into a conversation: the shown words, what the engine reads, who sent it (null: the person at this PC), nobody watching. */
  send: (sessionId: string, requestId: string, shown: string, engineText: string, actor: RequestActor | null, unattended: boolean) => Promise<unknown>;
  /** The connected vault's root (null: none). */
  vaultRoot: () => string | null;
  /** 해 보자: the creator with the talk as material (bots/talk-wire.ts over the proposals service). */
  startCreator?: (input: { expert: Expert; talk: Talk; material: string; provider: Provider | null; actor: RequestActor | null }) => Promise<{ proposalId: string; sessionId: string; sent: boolean; problem: string | null }>;
  /** Runs, teams and proposals (해 본 뒤). */
  runs?: () => WorkflowRun[];
  team?: (teamId: string) => { members: { expertId?: string | null }[] } | null;
  workTitle?: (workId: string) => string | null;
  defaultProvider: (expert: Expert) => Provider;
  getMeta: (key: string) => string | null;
  setMeta: (key: string, value: string) => void;
  publish: (event: WorkbenchEvent) => void;
  scrub: (text: string) => string;
  /** Told when a topic becomes an invitation admitted for the messenger, and when a topic is answered or lapses (talk-messenger.ts). */
  onTopic?: (topic: TalkTopic) => void;
  now?: () => number;
  /** The PC's day (attention, the note's date). Tests pass a fixed rule. */
  dayOf?: (at: number) => string;
};

export class TalkService {
  private readonly deps: TalkDeps;
  /** Told when a topic changed (the messenger module listens). Settable after construction (talk-wire.ts). */
  onTopic: ((topic: TalkTopic) => void) | null;
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: TalkDeps) {
    this.deps = deps;
    this.onTopic = deps.onTopic ?? null;
    if (!deps.getMeta(TALK_SINCE)) deps.setMeta(TALK_SINCE, String(this.now()));
  }

  now() { return this.deps.now?.() ?? Date.now(); }
  private day(at: number) { return (this.deps.dayOf ?? localDay)(at); }
  private get store() { return this.deps.store; }

  private expert(id: string): Expert {
    const found = this.deps.experts.get(id);
    if (!found) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    return found;
  }

  private changed(expertId: string, extra: { topicId?: string; talkId?: string } = {}) {
    this.deps.publish({ type: "experts.changed", expertId, ...extra });
  }

  // ── the setting: how often it speaks first ────────────────────────────────────────────────────

  settings(expertId: string): ExpertTalkSettings {
    return this.store.settings(expertId) ?? defaultSettings(expertId);
  }

  /** The person's choice per expert. Changing it starts the period afresh (no look at once: the next one after a period). */
  setFrequency(expertId: string, frequency: unknown): ExpertTalkSettings {
    this.expert(expertId);
    if (!TALK_FREQUENCIES.includes(frequency as TalkFrequency)) throw new HttpError(400, "talk_frequency", `먼저 말 거는 빈도는 ${TALK_FREQUENCIES.map((entry) => TALK_FREQUENCY_LABEL[entry]).join(" / ")} 가운데 하나입니다.`);
    const next: ExpertTalkSettings = { ...this.settings(expertId), frequency: frequency as TalkFrequency, lastLookAt: this.now() };
    this.store.putSettings(next);
    this.changed(expertId);
    return next;
  }

  view(expertId: string): ExpertTalkView {
    this.expert(expertId);
    this.lapseDue();
    return { settings: this.settings(expertId), topics: this.store.topics({ expertId }, 100), talks: this.store.talks(expertId, 100) };
  }

  /** The home list: invitations now (every expert), newest first; lapsed ones are gone from it. */
  topics(filter: { expertId?: string | null; states?: TalkTopic["state"][] } = {}): TalkTopic[] {
    this.lapseDue();
    return this.store.topics({ expertId: filter.expertId ?? null, states: filter.states ?? ["invited"] }, 200);
  }

  talks(expertId: string | null): Talk[] { return this.store.talks(expertId, 200); }

  talk(talkId: string): Talk {
    const found = this.store.talk(talkId);
    if (!found) throw new HttpError(404, "talk_missing", "그 커피챗을 찾지 못했습니다.");
    return found;
  }

  talkOfSession(sessionId: string): Talk | null { return this.store.talkOfSession(sessionId); }

  // ── 1. topics ────────────────────────────────────────────────────────────────────────────────

  /**
   * An engine offered a topic in an expert's conversation (`workbench-bot talk offer`). The gateway writes who and
   * where; the words are material, bounded and scrubbed. Answers one line for the engine.
   */
  offer(sessionId: string, input: { kind?: string; title?: string; body?: string; evidence?: string[] }): string {
    const session = this.deps.sessions().get(sessionId);
    if (!session?.expert || session.archivedAt) throw new TalkRefusal("전문가의 대화에서만 이야깃거리를 올릴 수 있습니다.");
    if (session.teamMember) throw new TalkRefusal("프로젝트 팀원 대화에서는 이야깃거리를 올리지 않습니다. 전문가의 자리에서 올려 주세요.");
    const expert = this.deps.experts.get(session.expert.expertId);
    if (!expert || expert.state === "retired") throw new TalkRefusal("퇴역했거나 찾을 수 없는 전문가라 올릴 수 없습니다.");
    const read = readOffer(input, this.deps.scrub);
    const now = this.now();
    const fromHere = this.store.topics({ expertId: expert.id }, 500).filter((topic) => topic.sessionId === sessionId && topic.createdAt > now - 86_400_000);
    const same = fromHere.find((topic) => topic.title === read.title && (topic.state === "offered" || topic.state === "invited"));
    if (same) return `이미 올린 이야깃거리입니다: 「${same.title}」`;
    if (fromHere.length >= TALK_LIMITS.offersPerRun) throw new TalkRefusal(`한 대화에서 하루에 이야깃거리는 ${TALK_LIMITS.offersPerRun}개까지 올립니다. 가장 좋은 하나면 충분합니다.`);
    // Asked: the person asked for one just now in the look conversation (the first topic answers it).
    const settings = this.settings(expert.id);
    const asked = settings.lookSessionId === sessionId && settings.askedAt !== null && settings.askedAt !== undefined;
    if (asked) this.store.putSettings({ ...settings, askedAt: null });
    const topic = this.make(expert, { ...read, origin: asked ? "asked" : "engine", sessionId, runId: null });
    return topic.state === "invited"
      ? `이야깃거리를 올렸습니다: 「${topic.title}」. 사람에게 초대로 갔습니다${topic.messenger ? "(메신저에도)" : "(PC 목록에)"}. 답하지 않으면 사흘 뒤 사라집니다.`
      : `이야깃거리를 올렸습니다: 「${topic.title}」. 사람이 정한 빈도에 따라 지금은 초대하지 않고 전문가의 이야깃거리 목록에만 둡니다.`;
  }

  /** A topic is made (engine, rule or asked) and invited by rule. */
  private make(expert: Expert, input: Pick<TalkTopic, "kind" | "title" | "body" | "evidence" | "sessionId" | "runId"> & { origin: TalkTopicOrigin; note?: TalkTopic["note"] }): TalkTopic {
    const now = this.now();
    let topic: TalkTopic = {
      id: randomUUID(), expertId: expert.id, kind: input.kind, title: input.title, body: input.body, evidence: input.evidence, state: "offered", origin: input.origin,
      sessionId: input.sessionId, runId: input.runId, invitedAt: null, messenger: false, lapseAt: now + LAPSE_MS, takenAt: null, talkId: null, closedAt: null, createdAt: now, updatedAt: now,
      ...(input.note ? { note: input.note } : {}),
    };
    this.lapseDue();
    const decision = inviteDecision(topic, this.settings(expert.id), this.store.topics({ expertId: expert.id }, 500), now);
    if (decision.invite) {
      // The messenger only when the number admits it; what the person asked for is not the system speaking first.
      const messenger = topic.origin !== "asked" && this.deps.attention.admit("talk_invitation", now, `topic:${topic.id}`);
      topic = { ...topic, state: "invited", invitedAt: now, lapseAt: now + LAPSE_MS, messenger };
    }
    this.store.putTopic(topic);
    this.store.pruneTopics(expert.id, TALK_LIMITS.topicsKept);
    this.changed(expert.id, { topicId: topic.id });
    if (topic.state === "invited") this.onTopic?.(topic);
    return topic;
  }

  /** Offered / invited topics past their time lapse: no message, no count, nothing sent again (HC-08). */
  lapseDue(): TalkTopic[] {
    const now = this.now(), gone: TalkTopic[] = [];
    for (const topic of this.store.topics({ states: ["offered", "invited"] }, 5_000)) {
      if (!lapsed(topic, now)) continue;
      const next: TalkTopic = { ...topic, state: "lapsed", closedAt: now, updatedAt: now };
      this.store.putTopic(next);
      gone.push(next);
      this.changed(next.expertId, { topicId: next.id });
      this.onTopic?.(next);
    }
    return gone;
  }

  /** 다음에: the person sets a topic aside (it is over; nothing comes back). */
  setAside(topicId: string): TalkTopic {
    this.lapseDue();
    const topic = this.store.topic(topicId);
    if (!topic) throw new HttpError(404, "topic_missing", "그 이야깃거리를 찾지 못했습니다.");
    if (topic.state !== "offered" && topic.state !== "invited") return topic;
    const now = this.now();
    const next: TalkTopic = { ...topic, state: "set_aside", closedAt: now, updatedAt: now };
    this.store.putTopic(next);
    this.changed(next.expertId, { topicId });
    this.onTopic?.(next);
    return next;
  }

  /** 지금 이야깃거리 하나: the person asks (always goes, like 지금 한 번 살펴보기; not counted against the number). */
  async askNow(expertId: string, provider?: Provider): Promise<{ sessionId: string }> {
    const expert = this.expert(expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", TALK_LINES.expertGone);
    return this.look(expert, true, provider);
  }

  /**
   * 0.5.8 54b (되살리기): an `old_note` topic the gateway made BY RULE from the vault (bots/revive-service.ts) — kept and
   * invited by exactly the same rules as every topic (frequency, one open invitation, lapse, the attention number).
   */
  offerByRule(expertId: string, input: { title: string; body: string; evidence: TalkTopic["evidence"]; note: NonNullable<TalkTopic["note"]>; origin: "rule" | "asked" }): TalkTopic {
    const expert = this.expert(expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", TALK_LINES.expertGone);
    return this.make(expert, { kind: "old_note", title: input.title, body: input.body, evidence: input.evidence, sessionId: null, runId: null, origin: input.origin, note: input.note });
  }

  /** One topic (any state), or null. */
  topicOf(topicId: string): TalkTopic | null { return this.store.topic(topicId); }

  /** The look conversation of an expert (made when first needed; read-only grant), and one request to find a topic. */
  private async look(expert: Expert, asked: boolean, provider?: Provider): Promise<{ sessionId: string }> {
    const settings = this.settings(expert.id);
    let session = settings.lookSessionId ? this.deps.sessions().get(settings.lookSessionId) : undefined;
    const wanted = provider ?? this.deps.defaultProvider(expert);
    if (!session || session.archivedAt || session.provider !== wanted) session = this.deps.createSession(expert.homeWorkId, { provider: wanted, purpose: "이야깃거리 찾기" }, false);
    if (!this.deps.bindTalkGrant(session.id, expert)) throw new HttpError(409, "talk_grant", "읽기만 하는 허락 범위를 붙이지 못해 이야깃거리를 찾지 않았습니다.");
    const now = this.now();
    this.store.putSettings({ ...settings, lookSessionId: session.id, lastLookAt: asked ? settings.lastLookAt : now, askedAt: asked ? now : settings.askedAt ?? null });
    const requestId = `talk-look-${randomUUID()}`;
    await this.deps.send(session.id, requestId, asked ? "지금 이야깃거리 하나를 청했습니다." : "이야깃거리 찾기(사람이 정한 빈도)", lookRequest(settings.frequency === "daily_short", asked), asked ? null : { kind: "expert", expertId: expert.id }, !asked);
    this.changed(expert.id);
    return { sessionId: session.id };
  }

  // ── 2. the talk ──────────────────────────────────────────────────────────────────────────────

  /** 이야기하기: open the talk of a topic (again: the same talk). `via`: where the person pressed. */
  async take(topicId: string, via: { kind: "pc" } | { kind: "messenger"; bindingId: string }, provider?: Provider): Promise<{ topic: TalkTopic; talk: Talk; opened: boolean }> {
    this.lapseDue();
    const topic = this.store.topic(topicId);
    if (!topic) throw new HttpError(404, "topic_missing", "그 이야깃거리를 찾지 못했습니다.");
    if (topic.state === "taken" && topic.talkId) return { topic, talk: this.talk(topic.talkId), opened: false };
    if (topic.state !== "offered" && topic.state !== "invited") throw new HttpError(409, "topic_closed", TALK_LINES.gone);
    const expert = this.expert(topic.expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", TALK_LINES.expertGone);
    const now = this.now();
    // The topic's mark first (synchronous up to here): a second press meanwhile finds it taken.
    const talkId = randomUUID();
    const taken: TalkTopic = { ...topic, state: "taken", takenAt: now, talkId, closedAt: now, updatedAt: now };
    this.store.putTopic(taken);
    const talk = this.open(expert, { id: talkId, topic: taken, subject: topic.title, via, provider });
    this.onTopic?.(taken);
    if (via.kind === "pc") await this.sendOpening(talk, taken, null);
    return { topic: taken, talk, opened: true };
  }

  /** 커피챗: the person starts a talk with an expert (with or without a subject). */
  async startCoffee(expertId: string, input: { subject?: unknown; provider?: unknown }, via: { kind: "pc" } | { kind: "messenger"; bindingId: string } = { kind: "pc" }): Promise<Talk> {
    const expert = this.expert(expertId);
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", TALK_LINES.expertGone);
    const subject = typeof input.subject === "string" ? cleanText(input.subject, this.deps.scrub).slice(0, TALK_LIMITS.subject) : "";
    const provider = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : undefined;
    const talk = this.open(expert, { id: randomUUID(), topic: null, subject: subject || `커피챗 ${this.day(this.now())}`, via, provider });
    if (via.kind === "pc") await this.sendOpening(talk, null, null);
    return talk;
  }

  /** The conversation, its mark, its grant and its 줄거리 file. */
  private open(expert: Expert, input: { id: string; topic: TalkTopic | null; subject: string; via: { kind: "pc" } | { kind: "messenger"; bindingId: string }; provider?: Provider }): Talk {
    const provider = input.provider ?? this.deps.defaultProvider(expert);
    let session = this.deps.createSession(expert.homeWorkId, { provider, purpose: `커피챗 · ${input.subject}`.slice(0, 80) }, false);
    session = this.deps.markTalk(session.id, input.id);
    if (!this.deps.bindTalkGrant(session.id, expert)) throw new HttpError(409, "talk_grant", "읽기만 하는 허락 범위를 붙이지 못해 커피챗을 열지 않았습니다.");
    // The same topic's file again (a talk taken up later), else a new one by the subject.
    const earlier = input.topic ? this.store.talks(expert.id, 2_000).find((talk) => talk.topicId === input.topic!.id || (talk.subject === input.subject && input.topic === null)) : null;
    const dir = join(this.deps.experts.folder(expert), TALK_DIR);
    mkdirSync(dir, { recursive: true });
    const threadFile = earlier?.threadFile ?? threadFileName(input.subject, (name) => existsSync(join(dir, name)));
    const path = join(dir, threadFile);
    if (!existsSync(path)) writeAtomic(path, threadStarter(input.subject));
    this.seeThread(expert.id, threadFile, readText(path));
    const now = this.now();
    const talk: Talk = { id: input.id, expertId: expert.id, topicId: input.topic?.id ?? null, subject: input.subject, sessionId: session.id, provider: session.provider, state: "open",
      openedVia: input.via.kind, bindingId: input.via.kind === "messenger" ? input.via.bindingId : null, threadFile, summary: null, kept: [], proposalId: null, createdAt: now, updatedAt: now };
    this.store.putTalk(talk);
    this.changed(expert.id, { talkId: talk.id, ...(input.topic ? { topicId: input.topic.id } : {}) });
    return talk;
  }

  /** The gateway's first request of a talk: a short shown line; the engine reads the opening (its instructions carry the rest). */
  private async sendOpening(talk: Talk, topic: TalkTopic | null, actor: RequestActor | null) {
    const requestId = this.openingId(talk);
    await this.deps.send(talk.sessionId, requestId, topic ? openingShown(topic.title) : coffeeShown(talk.subject.startsWith("커피챗 ") ? null : talk.subject), topic ? OPENING_ENGINE : COFFEE_ENGINE, actor, false);
  }

  /** The id of a talk's first request, recorded before it goes: it is never kept as the person's words. */
  openingId(talk: Talk): string {
    const requestId = `talk-open-${talk.id}`;
    this.store.markRequest(requestId, talk.id, this.now());
    return requestId;
  }

  /** The text the messenger's first request of a talk carries (the shown line and the opening, one request). */
  openingText(talk: Talk): string {
    const topic = talk.topicId ? this.store.topic(talk.topicId) : null;
    return `${topic ? openingShown(topic.title) : coffeeShown(talk.subject)}\n${topic ? OPENING_ENGINE : COFFEE_ENGINE}`;
  }

  /**
   * What a request of a talk receives (wired around the experts' run settings): the role note and the memory as
   * before, then the dialogue instructions for its kind, the topic and the 줄거리 — each as material. Others: as given.
   */
  settingsFor(session: Session, base: RunSettings): RunSettings {
    const talkId = session.expert?.talkId;
    const talk = talkId ? this.store.talk(talkId) : this.store.talkOfSession(session.id);
    if (!talk) return base;
    const expert = this.deps.experts.get(talk.expertId);
    const topic = talk.topicId ? this.store.topic(talk.topicId) : null;
    const parts = [base.instructions, talkInstructions(topic?.kind ?? "coffee")];
    if (topic && expert) parts.push(topicMaterial(topic, expert.name, this.deps.scrub));
    parts.push(threadMaterial(expert ? readText(this.threadPath(expert, talk)) : "", this.deps.scrub));
    return { ...base, instructions: parts.join("\n\n") };
  }

  // ── 3. 줄거리 ────────────────────────────────────────────────────────────────────────────────

  private threadPath(expert: Expert, talk: Talk) { return join(this.deps.experts.folder(expert), TALK_DIR, talk.threadFile); }

  /** The paths an expert's conversation must not write besides the role note and the memory: every expert's 이야기/ folder. */
  protectedRoots(): string[] {
    return this.deps.experts.list().map((expert) => join(this.deps.experts.folder(expert), TALK_DIR));
  }

  private seeThread(expertId: string, file: string, text: string): number {
    const seen = this.store.thread(expertId, file);
    const hash = sha(text);
    if (seen?.hash === hash) return seen.revision;
    const revision = (seen?.revision ?? 0) + 1;
    this.store.putThread(expertId, file, { hash, revision });
    return revision;
  }

  thread(talkId: string): TalkThread {
    const talk = this.talk(talkId), expert = this.expert(talk.expertId), path = this.threadPath(expert, talk);
    const text = readText(path);
    return { text, revision: this.seeThread(expert.id, talk.threadFile, text), path };
  }

  /** The person writes the 줄거리 (the revision the screen read is checked, like the role note). */
  writeThread(talkId: string, text: unknown, expectedRevision: unknown): TalkThread {
    const current = this.thread(talkId);
    if (current.revision !== expectedRevision) throw new HttpError(409, "thread_changed", "줄거리가 그사이 바뀌었습니다. 다시 열어 고쳐 주세요.");
    if (typeof text !== "string") throw new HttpError(400, "thread_text", "줄거리는 글이어야 합니다.");
    if (text.length > 100_000) throw new HttpError(400, "thread_text", "줄거리는 100,000자까지입니다.");
    writeAtomic(current.path, text.endsWith("\n") ? text : `${text}\n`);
    const talk = this.talk(talkId);
    this.changed(talk.expertId, { talkId });
    return this.thread(talkId);
  }

  /** An engine offers one line (`workbench-bot talk thread --line`): appended under "AI가 적은 줄", dated, one line. */
  threadLine(sessionId: string, line: string): string {
    const talk = this.talkFor(sessionId);
    const kept = cleanText(line, this.deps.scrub);
    if (!kept) throw new TalkRefusal("--line 뒤에 남길 한 줄을 적어 주세요.");
    if (kept.length > TALK_LIMITS.thread) throw new TalkRefusal(`줄거리에 붙일 줄은 ${TALK_LIMITS.thread}자까지입니다.`);
    const expert = this.expert(talk.expertId), path = this.threadPath(expert, talk);
    let text = readText(path);
    if (!text.trim()) text = threadStarter(talk.subject);
    const entry = `- ${this.day(this.now())} · ${kept.replace(/^[-*#>]+\s*/, "")}`;
    // The person may have moved or removed the heading: the AI part is always the end of the file.
    if (!text.includes(THREAD_AI_HEADING)) text = `${text.replace(/\n*$/, "\n\n")}${THREAD_AI_HEADING}\n\n`;
    writeAtomic(path, `${text.replace(/\n*$/, "\n")}${entry}\n`);
    this.seeThread(expert.id, talk.threadFile, readText(path));
    this.changed(talk.expertId, { talkId: talk.id });
    return "줄거리의 「AI가 적은 줄」에 붙였습니다. 사람이 고치거나 지울 수 있습니다.";
  }

  /** An engine offers the AI's summary for 내 말 남기기 (`workbench-bot talk summary --text`); the last one is kept. */
  summary(sessionId: string, text: string): string {
    const talk = this.talkFor(sessionId);
    const kept = blockMaterial(text, this.deps.scrub);
    if (!kept) throw new TalkRefusal("--text 뒤에 정리를 적어 주세요.");
    if (kept.length > TALK_LIMITS.summary) throw new TalkRefusal(`정리는 ${TALK_LIMITS.summary.toLocaleString("ko-KR")}자까지입니다.`);
    this.store.putTalk({ ...talk, summary: kept, updatedAt: this.now() });
    this.changed(talk.expertId, { talkId: talk.id });
    return "AI의 정리를 받았습니다. 노트에는 「AI 작성 · 내가 읽었다는 뜻이 아님」으로 따로 적힙니다.";
  }

  private talkFor(sessionId: string): Talk {
    const talk = this.store.talkOfSession(sessionId);
    if (!talk) throw new TalkRefusal("커피챗 대화에서만 쓸 수 있습니다.");
    return talk;
  }

  // ── 4. 내 말 남기기 ──────────────────────────────────────────────────────────────────────────

  /**
   * The person's own sentences of the talk, in order: the requests a person sent (at this PC or from the paired chat),
   * never one the gateway sent (its opening, a look), never another conversation's or a schedule's, never an engine's.
   */
  utterances(talk: Talk): TalkUtterance[] {
    const gateway = this.store.gatewayRequests(talk.id);
    return this.deps.items(talk.sessionId)
      .filter((item): item is Extract<TranscriptItem, { kind: "user" }> => item.kind === "user")
      .filter((item) => !gateway.has(item.id.replace(/^user:/, "")))
      .filter((item) => !item.from && !item.peer && !item.link && !item.scheduled && !item.undelivered)
      .filter((item) => !item.actor || item.actor.kind === "person" || item.actor.kind === "messenger")
      .filter((item) => item.text.trim().length > 0)
      .map(({ id, text }) => ({ id, text }));
  }

  mine(talk: Talk): string[] { return this.utterances(talk).map((item) => item.text); }

  /** The front matter template (the person's file when they replaced it; the generic default otherwise). */
  templatePath(): string { return join(this.deps.expertsRoot, NOTE_TEMPLATE_FILE); }

  template(): { text: string; path: string; own: boolean } {
    const path = this.templatePath();
    const own = existsSync(path);
    return { text: own ? readText(path) : NOTE_TEMPLATE_DEFAULT, path, own };
  }

  writeTemplate(text: unknown): { text: string; path: string; own: boolean } {
    if (typeof text !== "string" || text.length > 20_000) throw new HttpError(400, "template_text", "양식은 20,000자까지의 글입니다.");
    if (!/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(text)) throw new HttpError(400, "template_text", "양식은 --- 로 시작하고 --- 로 닫는 머리말이어야 합니다.");
    mkdirSync(join(this.templatePath(), ".."), { recursive: true });
    writeAtomic(this.templatePath(), text);
    return this.template();
  }

  /** The front matter from the template: only the part between the first two `---` lines; placeholders filled (YAML-safe). */
  private frontMatter(values: Record<string, string>): string {
    const raw = this.template().text.replace(/\r\n?/g, "\n");
    const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw) ?? /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(NOTE_TEMPLATE_DEFAULT)!;
    const quoted = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\n/g, " ");
    const body = match[1]!.replace(/\{\{(title|date|expert|topic)\}\}/g, (_all, key: string) => quoted(values[key] ?? ""));
    return `---\n${body}\n---\n`;
  }

  /** Where kept notes go: the vault's inbox folder (a top-level folder named like an inbox) when a vault is connected and has one, else the expert's folder. */
  keepPlace(expert: Expert): { dir: string; where: "vault" | "expert" } {
    const root = this.deps.vaultRoot();
    if (root && existsSync(root)) {
      try {
        const realRoot = realpathSync(root);
        const inbox = readdirSync(realRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name)
          .filter((name) => /inbox|받은\s*편지함|인박스/i.test(name))
          .sort((a, b) => a.localeCompare(b, "ko"))[0];
        if (inbox) {
          const dir = join(realRoot, inbox);
          // Never through a link out of the vault.
          if (!lstatSync(dir).isSymbolicLink() && inside(realpathSync(dir), realRoot)) return { dir, where: "vault" };
        }
      } catch { /* the vault cannot be read now: the expert's folder */ }
    }
    return { dir: join(this.deps.experts.folder(expert), TALK_DIR, "남긴 노트"), where: "expert" };
  }

  /** 남겨: a NEW note from the talk (create-only; a second keep makes another file, never overwrites). */
  keep(talkId: string, selected?: unknown): TalkKeptNote {
    const talk = this.talk(talkId), expert = this.expert(talk.expertId);
    let mine = this.utterances(talk);
    if (selected !== undefined) {
      if (!Array.isArray(selected) || !selected.length || selected.length > mine.length) throw new HttpError(400, "keep_selection", "이 대화에서 남길 내 말을 골라 주세요.");
      const ids = new Set<unknown>(selected);
      mine = mine.filter((item) => ids.has(item.id));
      if (mine.length !== selected.length) throw new HttpError(409, "keep_selection", "골랐던 발언을 확인할 수 없습니다. 내 말을 다시 선택해 주세요.");
    }
    if (!mine.length) throw new HttpError(409, "keep_empty", "아직 내가 한 말이 없어 남길 것이 없습니다.");
    const topic = talk.topicId ? this.store.topic(talk.topicId) : null;
    const now = this.now(), date = this.day(now);
    const title = `${talk.subject} — 커피챗 ${date}`;
    const text = [
      this.frontMatter({ title, date, expert: expert.name, topic: topic?.title ?? talk.subject }),
      `# ${title}`,
      "",
      `전문가 「${expert.name}」와 나눈 이야기에서 남긴 노트입니다. 아래 「내 말」은 내가 친 문장 그대로입니다.`,
      "",
      KEEP_MINE_HEADING,
      "",
      mine.map((item) => quoteVerbatim(item.text)).join("\n\n"),
      "",
      KEEP_AI_HEADING,
      "",
      // 0.5.8 54a review F5: the AI's words are inert in the person's vault (text-guard.ts `inertQuote`: no tag, link, embed, HTML).
      talk.summary ? inertQuote(talk.summary, this.deps.scrub) : "(전문가가 정리를 올리지 않았습니다.)",
      "",
      "## 발언 원문과 대화 근거",
      "",
      ...mine.map((item, index) => `- [내 발언 ${index + 1} 원문](workbench://session/${encodeURIComponent(talk.sessionId)}#${encodeURIComponent(item.id)})`),
      ...(topic?.evidence ?? []).map((basis) => inertQuote(`대화 근거 · ${basis.name}${basis.ref ? ` · ${basis.ref}` : ""}`, this.deps.scrub)),
      "",
      ...KEEP_QUESTIONS.flatMap((question) => [`## ${question}`, "", ""]),
    ].join("\n");
    const place = this.keepPlace(expert);
    mkdirSync(place.dir, { recursive: true });
    const base = threadFileName(`${talk.subject} 커피챗 ${date}`, (name) => existsSync(join(place.dir, name)));
    const path = this.createOnly(place.dir, base, text);
    this.store.putTalk({ ...talk, kept: [...talk.kept, path], updatedAt: now });
    this.changed(talk.expertId, { talkId });
    return { path, where: place.where, mine: mine.length, summary: Boolean(talk.summary) };
  }

  /** Write a new file; never an existing one (O_EXCL), a number added when the name is taken meanwhile. */
  private createOnly(dir: string, name: string, text: string): string {
    const stem = name.replace(/\.md$/, "");
    for (let index = 1; index < 100; index += 1) {
      const path = join(dir, index === 1 ? name : `${stem} (${index}).md`);
      let fd: number;
      try { fd = openSync(path, "wx", 0o644); } catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw new HttpError(500, "keep_write", `노트를 쓰지 못했습니다: ${(error as Error).message}`); }
      try { writeSync(fd, text); } finally { closeSync(fd); }
      return path;
    }
    throw new HttpError(409, "keep_write", "같은 이름의 노트가 너무 많아 쓰지 않았습니다.");
  }

  // ── 5. 해 보자, and back ──────────────────────────────────────────────────────────────────────

  /** HC-12: an engine asking for a project through any tool path. One line, nothing happens. */
  refuseProject(): never { throw new TalkRefusal(TALK_LINES.projectRefused); }

  /** 해 보자 — the person only (the PC route, the messenger's button): the creator starts with the talk as material. */
  async project(talkId: string, input: { provider?: unknown } = {}, actor: RequestActor | null = null): Promise<TalkProjectStart> {
    const talk = this.talk(talkId), expert = this.expert(talk.expertId);
    if (talk.proposalId) return { proposalId: talk.proposalId, sessionId: talk.creatorSessionId ?? "", sent: true, problem: null, again: true };
    if (!this.deps.startCreator) throw new HttpError(501, "creator_off", "팀 꾸리기를 시작할 수 없습니다.");
    const provider: Provider | null = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : null;
    const started = await this.deps.startCreator({ expert, talk, material: this.material(talk, expert), provider, actor });
    this.store.putTalk({ ...this.talk(talkId), proposalId: started.proposalId, creatorSessionId: started.sessionId, updatedAt: this.now() });
    this.changed(talk.expertId, { talkId });
    return { ...started, again: false };
  }

  /** The talk as the creator's material: the person's words, the expert's answers, the 줄거리 (framed by the caller). */
  material(talk: Talk, expert: Expert): string {
    const personItems = new Set(this.utterances(talk).map((item) => item.id));
    const lines: string[] = [`커피챗 「${cleanText(talk.subject, this.deps.scrub)}」 (전문가 「${cleanText(expert.name, this.deps.scrub)}」)`];
    for (const item of this.deps.items(talk.sessionId)) {
      if (item.kind === "user" && personItems.has(item.id)) lines.push(`[사람] ${blockMaterial(item.text, this.deps.scrub)}`);
      else if (item.kind === "assistant" && item.text.trim()) lines.push(`[전문가] ${blockMaterial(item.text, this.deps.scrub)}`);
    }
    lines.push("", "줄거리:", blockMaterial(readText(this.threadPath(expert, talk)), this.deps.scrub));
    const text = lines.join("\n");
    return text.length > 24_000 ? `${text.slice(0, 4_000)}\n(가운데 줄임)\n${text.slice(text.length - 20_000)}` : text;
  }

  /**
   * 해 본 뒤 — runs that ended (done, stopped, failed) since 0.5.8 started: ONE topic per (expert, run) for every expert
   * that took part (a lent member) or from whose talk the run's proposal came. Idempotent (kept in the store).
   */
  afterPractice(): TalkTopic[] {
    if (!this.deps.runs) return [];
    const since = Number(this.deps.getMeta(TALK_SINCE) ?? this.now());
    const made: TalkTopic[] = [];
    for (const run of this.deps.runs()) {
      if (!ENDED.has(run.state) || !run.endedAt || run.endedAt < since) continue;
      const ids = new Set<string>();
      for (const member of this.deps.team?.(run.teamId)?.members ?? []) if (member.expertId) ids.add(member.expertId);
      if (run.proposalId) for (const talk of this.store.talks(null, 2_000)) if (talk.proposalId === run.proposalId) ids.add(talk.expertId);
      for (const expertId of ids) {
        if (this.store.afterMade(run.id, expertId)) continue;
        this.store.markAfter(run.id, expertId, this.now());
        const expert = this.deps.experts.get(expertId);
        if (!expert || expert.state === "retired") continue;
        const title = this.deps.workTitle?.(run.workId) ?? run.title;
        const text = afterPracticeTopic(cleanText(title, this.deps.scrub).slice(0, 60), run.state === "done" ? "done" : run.state === "cancelled" ? "stopped" : "failed");
        made.push(this.make(expert, { kind: "after_practice", title: text.title.slice(0, TALK_LIMITS.title), body: text.body, evidence: [{ name: `프로젝트 「${cleanText(title, this.deps.scrub).slice(0, 60)}」의 업무일지`, ref: null }], sessionId: null, runId: run.id, origin: "rule" }));
      }
    }
    return made;
  }

  // ── the minute's look ────────────────────────────────────────────────────────────────────────

  /** Lapse, 해 본 뒤, and the looks by frequency (each a request in the expert's look conversation, read-only, unattended). */
  async tick(): Promise<void> {
    this.lapseDue();
    try { this.afterPractice(); } catch (error) { console.error("talk: after practice:", error instanceof Error ? error.message : error); }
    const now = this.now();
    for (const settings of this.store.allSettings()) {
      if (settings.frequency === DEFAULT_FREQUENCY) continue;
      const expert = this.deps.experts.get(settings.expertId);
      if (!expert || expert.state !== "active") continue;
      if (!lookDue(settings, this.store.topics({ expertId: expert.id }, 500), now)) continue;
      try { await this.look(expert, false); } catch (error) { console.error("talk: look:", error instanceof Error ? error.message : error); this.store.putSettings({ ...this.settings(expert.id), lastLookAt: now }); }
    }
  }

  start(tickMs = TICK_MS) {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, tickMs);
    this.timer.unref?.();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
