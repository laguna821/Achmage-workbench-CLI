import { reviewedDraft } from "./start-review.ts";
import { revisionHash } from "./hash.ts";
import { randomUUID } from "node:crypto";
import type { CreateSessionRequest, ProjectNote, ProjectProposal, ProposalApproval, ProposalDraft, ProposalEntrance, ProposalRevision, ProposalSummary, ProposalView, Provider, ReadinessItem, RequestActor, Session, TranscriptItem, Work, WorkbenchEvent } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { shownArg } from "../spool-folders.ts";
import { EXPERT_STARTERS, EXPERT_STARTER_LABEL, type ExpertStarter } from "@workbench/contracts";
import { creatorRequest, creatorShownText, expertCreatorRequest, readTabs, type CreatorExpert, type CreatorProject, type CreatorTab } from "./creator.ts";
import { NO_TEAM_LINE_PREFIX, isNoTeam, isReentry, type NoTeamAcceptance } from "@workbench/contracts";
import { earlierAnswers, startReentry, type NoteWriter, type ReentryReservation } from "./reentry.ts";
import { questionKey, settleQuestions } from "./plan-guard.ts";
import { checkExpertReadiness, expertPlanMarkdown, starterDraft, starterLine } from "./expert-draft.ts";
import { DRAFT_LIMITS, readDraft } from "./draft.ts";
import { provisionId } from "./hash.ts";
import { planMarkdown, type PlanNames } from "./plan-markdown.ts";
import { checkReadiness, type ReadinessFacts } from "./readiness.ts";
import { RevisionLimit, type BotStore, type ProposalRecord } from "./store.ts";

// The proposals of 0.5.7 B1 (plan § 2.3, § 3.5): a creator conversation is started for a project (entrance B) or from a
// finished conversation (entrance C); it writes revisions of one proposal through `workbench-bot propose`; a person
// answers its questions, approves exactly one revision (by its hash), declines or puts it off. The gateway never calls
// a model here, and nothing an engine hands in decides who approved: approving is the HTTP route's alone (bots/http.ts).

export const PROPOSAL_CHANGED = "제안이 바뀌었습니다. 다시 확인해 주세요.";
const OPEN_STATES = new Set(["draft", "offered", "interviewing"]);

export type ToolAnswer = { code: number; stdout: string; stderr: string };

export type CreatorChannelTurn = {
  origin: import("@workbench/contracts").RequestOrigin;
  requestId: string;
  remember: (sessionId: string, requestId: string) => void;
};

export type BotServiceOptions = {
  store: BotStore;
  publish: (event: WorkbenchEvent) => void;
  sessions: () => ReadonlyMap<string, Session>;
  works: () => ReadonlyMap<string, Work>;
  createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => Session;
  /** Marks a conversation as this proposal's creator (`Session.creator`). */
  markCreator: (sessionId: string, proposalId: string) => Session;
  /** Sends a request the person started (shown text in the conversation, the engine reads `engineText`). */
  send: (sessionId: string, requestId: string, text: string, engineText: string, origin?: import("@workbench/contracts").RequestOrigin) => Promise<unknown>;
  note: (work: Work) => ProjectNote | null;
  documents: (workId: string) => { name: string }[];
  items: (sessionId: string) => readonly TranscriptItem[];
  /** The skills a conversation of this engine in this project can use (for the creator's material). */
  skills: (provider: Provider, work: Work) => Promise<{ name: string; description: string }[]>;
  /** The facts readiness is checked against, for a project's folder (null: a new project). */
  facts: (folder: string | null) => ReadinessFacts;
  defaultProvider: () => Provider;
  /** Stored secrets and token shapes hidden (the same as workbench-peers). */
  scrub: (text: string) => string;
  document?: (artifactId: string) => string | null;
  /** 0.5.7 D2: an expert's name for the plan's role table. */
  expertName?: (expertId: string) => string | null;
  now?: () => number;
  /** (C4) The managed place the expert creator's conversations live in (made when first needed). */
  creatorHome?: () => Work;
  /** (C4) What the expert creator reads first: the person's projects, the experts and their missions, skills per engine. */
  expertCatalog?: () => Promise<{ projects: CreatorProject[]; experts: CreatorExpert[]; skills: { provider: Provider; names: string[] }[] }>;
  /** 0.5.8 51d: puts a no-team answer's line into the project note (absent: the acceptance says it could not be written). */
  writeNoTeam?: NoteWriter;
};

/** (C4) The longest description a person gives 「전문가 만들기」. */
export const EXPERT_DESCRIPTION_CHARS = 2_000;

export class BotService {
  private readonly options: BotServiceOptions;
  /** 0.5.7 D2 (bots/offer-service.ts): where a proposal's messenger message stands, for the list and the view. */
  offerOf: ((proposalId: string) => import("@workbench/contracts").ProposalOffer | null) | null = null;
  /** 0.5.8 55b (E3): the candidate lines the person chose on 「여기서 설명이 모자랐습니다」, handed to a re-entry creator once. */
  candidateLines: ((workId: string) => { lines: string[]; handed: (count: number) => void }) | null = null;
  constructor(options: BotServiceOptions) { this.options = options; }

  private now() { return this.options.now?.() ?? Date.now(); }
  private changed(proposalId: string | null, workId: string | null) { this.options.publish({ type: "bots.changed", proposalId, workId }); }

  private record(id: string): ProposalRecord {
    const record = this.options.store.record(id);
    if (!record) throw new HttpError(404, "proposal_missing", "제안을 찾지 못했습니다.");
    return record;
  }

  private names(proposal: { id: string }, number: number): PlanNames {
    const sessions = this.options.sessions(), works = this.options.works();
    return {
      session: (id) => sessions.get(id)?.purpose ?? null,
      work: (id) => works.get(id)?.title ?? null,
      document: (id) => this.options.document?.(id) ?? null,
      expert: (id) => this.options.expertName?.(id) ?? null,
      number,
      proposalId: proposal.id,
    };
  }

  /** The plan of a revision as a person reads it (작전지도; an expert's: 전문가 계획). */
  plan(proposalId: string, revision: ProposalRevision, number: number): string {
    if (revision.kind === "new_expert") {
      const works = this.options.works();
      return expertPlanMarkdown(revision, { number, work: (id) => works.get(id)?.title ?? null, expert: (id) => this.options.expertName?.(id) ?? null });
    }
    return planMarkdown(revision, this.names({ id: proposalId }, number));
  }

  /** Readiness of a draft by rule: a team plan's (roles' skills filled in) or an expert plan's. */
  private async readiness(draft: ProposalDraft, folder: string | null): Promise<{ roles: ProposalDraft["roles"]; items: ReadinessItem[] }> {
    if (draft.kind === "new_expert") return { roles: [], items: await checkExpertReadiness(draft, this.options.facts(null), this.options.defaultProvider()) };
    return checkReadiness(draft, this.options.facts(folder));
  }

  // ── starting a creator ─────────────────────────────────────────────────────────────────────

  /**
   * Entrance B (`team`: a project) or C (`repeat`: a finished conversation). Makes the proposal and its creator
   * conversation, then sends the first request: what to do first and the project's record as material.
   * `activate`: whether the new conversation becomes the project's current one (the caller decides).
   */
  async startCreator(input: { entrance: ProposalEntrance; workId?: unknown; sessionId?: unknown; tabs?: unknown; provider?: unknown; activate?: unknown; description?: unknown; starter?: unknown; runId?: unknown; stepId?: unknown; lines?: unknown }, channel?: CreatorChannelTurn, reserved?: ReentryReservation): Promise<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }> {
    if (input.entrance === "expert") return this.startExpertCreator(input);
    // 0.5.8 51d: the creator called back (amend / reframe / shorten / tools-changed) — reentry.ts.
    if (isReentry(input.entrance)) return startReentry(this.reentryDeps(), { ...input, entrance: input.entrance }, channel, reserved);
    const works = this.options.works(), sessions = this.options.sessions();
    let work: Work | undefined, from: Session | undefined;
    if (input.entrance === "team") {
      work = typeof input.workId === "string" ? works.get(input.workId) : undefined;
      if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    } else if (input.entrance === "repeat") {
      from = typeof input.sessionId === "string" ? sessions.get(input.sessionId) : undefined;
      if (!from) throw new HttpError(404, "session_missing", "대화를 찾지 못했습니다.");
      if (from.creator) throw new HttpError(409, "creator_from_creator", "팀 꾸리기 대화에서는 시작할 수 없습니다.");
      if (from.status !== "idle" && from.status !== "error") throw new HttpError(409, "session_busy", "대화가 끝난 뒤에 시작해 주세요.");
      work = works.get(from.workId);
      if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    } else throw new HttpError(400, "entrance", "입구는 team 또는 repeat입니다.");
    if (work.archivedAt) throw new HttpError(409, "work_archived", "보관한 프로젝트에서는 시작할 수 없습니다.");
    if (work.messengerHome) throw new HttpError(409, "messenger_home", "메신저 자리에서는 팀을 꾸리지 않습니다. 프로젝트에서 시작해 주세요.");
    const provider: Provider = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : this.options.defaultProvider();
    const tabs: CreatorTab[] = readTabs(input.tabs);
    const at = this.now();
    const id = randomUUID();
    // The conversation first: when it cannot be made (an engine the project cannot use), nothing else is written.
    let session = this.options.createSession(work.id, { provider, purpose: input.entrance === "team" ? "팀 꾸리기" : `다음에도 맡기기 · ${from!.purpose}`.slice(0, 80) }, input.activate === true);
    this.options.store.create({ id, workId: work.id, entrance: input.entrance, creatorSessionId: session.id, fromSessionId: from?.id ?? null, state: "interviewing", at });
    const replaced = this.options.store.supersede(work.id, input.entrance, id, at);
    session = this.options.markCreator(session.id, id);
    for (const old of replaced) this.changed(old, work.id);
    this.changed(id, work.id);
    let sent = true, problem: string | null = null;
    try {
      const text = creatorRequest({
        entrance: input.entrance, work, note: this.options.note(work), documents: this.options.documents(work.id), tabs,
        skills: await this.options.skills(provider, work).catch(() => []),
        from: from ? { session: from, items: this.options.items(from.id) } : null, scrub: this.options.scrub,
        // (C4) Entrance C may propose a mission more for an existing expert instead of a team.
        experts: from && this.options.expertCatalog ? (await this.options.expertCatalog().catch(() => null))?.experts ?? [] : [],
        // 0.5.8 51d (rule 10): what the person already answered in this project.
        earlier: earlierAnswers(this.options.store, work.id, id),
      });
      await this.options.send(session.id, `creator-${id}`, creatorShownText(input.entrance), text);
    } catch (error) {
      sent = false;
      problem = error instanceof Error ? error.message : String(error);
    }
    return { proposal: this.options.store.get(id)!, session, sent, problem };
  }

  /**
   * (C4) Entrance A, 「전문가 만들기」: no project. The creator's conversation lives in the managed creator place
   * (`Work.creatorHome`); a starter the person picked is the plan's first revision at once (the person's choice); the
   * creator's first request carries the description, the starter, the projects, the experts and the skills as material.
   */
  private async startExpertCreator(input: { provider?: unknown; activate?: unknown; description?: unknown; starter?: unknown }): Promise<{ proposal: ProjectProposal; session: Session; sent: boolean; problem: string | null }> {
    if (!this.options.creatorHome) throw new HttpError(501, "experts_off", "전문가 기능이 없어 전문가를 만들 수 없습니다.");
    const description = typeof input.description === "string" ? input.description.trim() : "";
    if (description.length > EXPERT_DESCRIPTION_CHARS) throw new HttpError(400, "description", `설명은 ${EXPERT_DESCRIPTION_CHARS.toLocaleString("ko-KR")}자까지 적어 주세요.`);
    if (input.starter !== undefined && input.starter !== null && !EXPERT_STARTERS.includes(input.starter as ExpertStarter)) throw new HttpError(400, "starter", "견본은 연구, 문서 · 행정, 학술지 편집, 강의, 개발, 비서 중 하나입니다.");
    const starter = (input.starter ?? null) as ExpertStarter | null;
    const provider: Provider = input.provider === "claude" || input.provider === "codex" || input.provider === "gemini" ? input.provider : this.options.defaultProvider();
    const home = this.options.creatorHome();
    const at = this.now();
    const id = randomUUID();
    const purpose = starter ? `전문가 만들기 · ${EXPERT_STARTER_LABEL[starter]}` : "전문가 만들기";
    let session = this.options.createSession(home.id, { provider, purpose }, input.activate === true);
    this.options.store.create({ id, workId: null, entrance: "expert", creatorSessionId: session.id, state: "interviewing", at });
    session = this.options.markCreator(session.id, id);
    if (starter) {
      const draft = starterDraft(starter);
      const { items } = await this.readiness(draft, null);
      this.options.store.append(id, draft, items, { kind: "person" }, at, () => undefined);
    }
    this.changed(id, null);
    let sent = true, problem: string | null = null;
    try {
      const catalog = this.options.expertCatalog ? await this.options.expertCatalog().catch(() => null) : null;
      const text = expertCreatorRequest({
        description: this.options.scrub(description), starter: starter ? { label: EXPERT_STARTER_LABEL[starter], line: starterLine(starter) } : null,
        projects: catalog?.projects ?? [], experts: catalog?.experts ?? [], skills: catalog?.skills ?? [], scrub: this.options.scrub,
      });
      const shown = `${creatorShownText("expert")}${starter ? ` 견본: ${EXPERT_STARTER_LABEL[starter]}.` : ""}${description ? ` 설명: ${description.length > 200 ? `${description.slice(0, 200)}…` : description}` : ""}`;
      await this.options.send(session.id, `creator-${id}`, shown, text);
    } catch (error) {
      sent = false;
      problem = error instanceof Error ? error.message : String(error);
    }
    return { proposal: this.options.store.get(id)!, session, sent, problem };
  }

  // ── what an engine may do (workbench-bot) ───────────────────────────────────────────────────

  /** The proposal a conversation is the creator of, or why it may not write one. */
  private creatorOf(sessionId: string): { session: Session; record: ProposalRecord } | string {
    const session = this.options.sessions().get(sessionId);
    if (!session || session.archivedAt) return "이 대화에서는 쓸 수 없습니다(보관했거나 없는 대화입니다).";
    const record = session.creator ? this.options.store.record(session.creator.proposalId) : null;
    if (!record || record.creatorSessionId !== session.id) return "팀 꾸리기 대화에서만 제안을 쓸 수 있습니다.";
    return { session, record };
  }

  /** `workbench-bot propose`: the draft (JSON) as a new revision of the conversation's proposal. */
  async propose(sessionId: string, input: string): Promise<ToolAnswer> {
    const fail = (message: string): ToolAnswer => ({ code: 1, stdout: "", stderr: `workbench-bot: ${message}\n` });
    const creator = this.creatorOf(sessionId);
    if (typeof creator === "string") return fail(creator);
    const { record } = creator;
    if (!OPEN_STATES.has(record.state)) return fail(closedLine(record));
    if (Buffer.byteLength(input) > DRAFT_LIMITS.requestBytes) return fail(`제안이 너무 큽니다(${DRAFT_LIMITS.requestBytes / 1024} KB까지).`);
    let parsed: unknown;
    try { parsed = JSON.parse(input); } catch { return fail("제안을 JSON으로 읽지 못했습니다. JSON 객체 하나를 표준 입력이나 --file 로 주세요."); }
    const read = readDraft(parsed, { workId: record.workId ?? null, scrub: this.options.scrub, entrance: record.entrance ?? null });
    if (!read.ok) {
      const shown = read.errors.slice(0, DRAFT_LIMITS.errorsShown).map((line) => `- ${shownArg(line, 300)}`);
      const more = read.errors.length > shown.length ? [`- 그 밖에 ${read.errors.length - shown.length}개`] : [];
      return fail(`제안을 받지 못했습니다. 고칠 칸:\n${[...shown, ...more].join("\n")}`);
    }
    // 0.5.8 51d (rule 10, HC-17; Z4): a question the person already answered is filled with that answer (기록에서 확인),
    // not asked again; one round of questions for a result used once.
    const settled = settleQuestions(this.keepPersonAnswers(record.id, read.draft), this.options.store.revisions(record.id), record.workId ? earlierAnswers(this.options.store, record.workId, record.id) : null);
    if (settled.errors.length) return fail(`제안을 받지 못했습니다. 고칠 칸:\n${settled.errors.slice(0, DRAFT_LIMITS.errorsShown).map((line) => `- ${shownArg(line, 300)}`).join("\n")}`);
    const draft = settled.draft;
    const work = record.workId ? this.options.works().get(record.workId) : undefined;
    const { roles, items } = await this.readiness(draft, work?.cwd ?? null);
    let result;
    try {
      result = this.options.store.append(record.id, { ...draft, roles }, items, { kind: "relay", fromSessionId: sessionId }, this.now(), (now) => {
        if (!OPEN_STATES.has(now.state)) throw new Closed(closedLine(now));
      });
    } catch (error) {
      if (error instanceof Closed || error instanceof RevisionLimit) return fail(error.message);
      throw error;
    }
    if (result.appended) this.changed(record.id, record.workId ?? null);
    const lines = [
      result.appended ? `제안을 받았습니다 · 판 ${result.number}` : `같은 내용이라 판 ${result.number} 그대로입니다`,
      `해시: ${result.revision.hash}`,
      ...(settled.filled ? [`이미 답한 질문 ${settled.filled}개는 묻지 않고 그 답으로 채웠습니다(기록에서 확인). 다시 묻지 마세요.`] : []),
      ...(settled.hinted ? [`앞에서 답한 질문과 말이 달라진 질문 ${settled.hinted}개는 열어 두고, 사람에게 전의 답을 함께 보여 줍니다.`] : []),
      ...readinessLines(result.revision.readiness),
      ...questionLines(result.revision),
      "사람은 화면에서 이 계획을 보고 고치거나 승인합니다. 승인은 사람만 합니다.",
    ];
    return { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
  }

  /** `workbench-bot status`: the conversation's proposal — state, revision, questions, readiness. */
  status(sessionId: string): ToolAnswer {
    const creator = this.creatorOf(sessionId);
    if (typeof creator === "string") return { code: 1, stdout: "", stderr: `workbench-bot: ${creator}\n` };
    const { record } = creator;
    const current = this.options.store.current(record.id);
    const lines = [`제안 상태: ${STATE_WORD[record.state]}${record.state === "approved" ? " (사람이 승인함)" : ""}`];
    if (!current) lines.push("아직 쓴 계획이 없습니다. workbench-bot propose 로 첫 판을 써 주세요.");
    else {
      lines.push(`지금 판: ${current.number} · 제목 「${shownArg(current.revision.title, 120)}」`, `해시: ${current.revision.hash}`);
      lines.push(...readinessLines(current.revision.readiness), ...questionLines(current.revision));
    }
    return { code: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
  }

  /**
   * A person's answers given at the screen stay when the creator's next draft leaves the same question unanswered.
   * 0.5.8 51d (rule 10; the coordinator's D5, this function edited by unit 51d): "the same question" is the same words
   * after NFC, space folding, case folding and the closing ?.!… removed (plan-guard.ts `questionKey`, unit 51a's rule),
   * under any id — a reworded-only question keeps the person's answer. Any of the person's answers in this proposal
   * counts, not only the newest revision's.
   */
  private keepPersonAnswers(proposalId: string, draft: ProposalDraft): ProposalDraft {
    const revisions = this.options.store.revisions(proposalId);
    if (!revisions.length) return draft;
    const answered = new Map<string, Pick<ProposalRevision["openQuestions"][number], "answer" | "answerPlace">>();
    for (const revision of revisions) for (const question of revision.openQuestions) if (question.answer && question.answeredBy === "person") answered.set(questionKey(question.text), { answer: question.answer, answerPlace: question.answerPlace });
    return {
      ...draft,
      openQuestions: draft.openQuestions.map((question) => {
        const answer = answered.get(questionKey(question.text));
        return answer !== undefined && (!question.answer || question.answer === answer.answer) ? { ...question, ...answer, answeredBy: "person" as const } : question;
      }),
    };
  }

  // ── what a person does (the PC screen's routes) ────────────────────────────────────────────

  summaries(workId?: string | null): ProposalSummary[] {
    return this.options.store.list(workId ?? null).map((record) => {
      const current = this.options.store.current(record.id);
      return {
        id: record.id, workId: record.workId ?? null, entrance: record.entrance ?? null, state: record.state, title: current?.revision.title ?? "",
        creatorSessionId: record.creatorSessionId, revisions: record.revisionCount, hash: current?.revision.hash ?? null,
        openQuestions: current?.revision.openQuestions.filter((question) => !question.answer).length ?? 0,
        snoozedUntil: record.snoozedUntil ?? null, approvedHash: record.approvedHash, updatedAt: record.updatedAt,
        caseId: record.caseId ?? null, ...(this.offerOf ? { offer: this.offerOf(record.id) } : {}),
      };
    });
  }

  /** One proposal with its plan; readiness checked again now (the revision keeps what it was). */
  async view(id: string): Promise<ProposalView> {
    const proposal = this.options.store.get(id);
    if (!proposal) throw new HttpError(404, "proposal_missing", "제안을 찾지 못했습니다.");
    const current = this.options.store.current(id);
    const offer = this.offerOf ? { offer: this.offerOf(id) } : {};
    if (!current) return { proposal, plan: null, readiness: [], ...offer };
    const work = proposal.workId ? this.options.works().get(proposal.workId) : undefined;
    const { roles, items } = await this.readiness(current.revision, work?.cwd ?? null);
    const now = { ...current.revision, roles, readiness: items };
    return { proposal, plan: this.plan(id, now, current.number), readiness: items, ...offer };
  }

  /** One submission makes one plan revision and one message to its creator. */
  answer(id: string, input: { questionId?: unknown; answer?: unknown; answers?: unknown; hash?: unknown }, place: import("@workbench/contracts").CardPlace = "pc"): { proposal: ProjectProposal; hash: string } {
    const record = this.record(id);
    if (!OPEN_STATES.has(record.state)) throw new HttpError(409, "proposal_closed", closedLine(record));
    const current = this.options.store.current(id);
    if (!current) throw new HttpError(409, "proposal_empty", "아직 계획이 없습니다.");
    if (input.hash !== undefined && input.hash !== current.revision.hash) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
    if (place === "phone" && typeof input.hash !== "string") throw new HttpError(400, "revision_required", "보고 있는 작전지도 판이 필요합니다.");
    const batch = input.answers !== undefined;
    if (batch && (typeof input.hash !== "string" || input.questionId !== undefined || input.answer !== undefined)) throw new HttpError(400, "answers", "일괄 답변에는 확인한 판과 질문별 답이 필요합니다.");
    const rows = batch ? input.answers : [input];
    if (!Array.isArray(rows) || !rows.length || rows.length > DRAFT_LIMITS.questions) throw new HttpError(400, "answers", "보낼 답을 골라 주세요.");
    const answers = new Map<string, string>();
    const lines: string[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object" || typeof row.questionId !== "string") throw new HttpError(400, "answers", "질문을 확인해 주세요.");
      const question = current.revision.openQuestions.find((entry) => entry.id === row.questionId);
      if (!question) throw new HttpError(404, "question_missing", "그 질문을 찾지 못했습니다.");
      if (answers.has(question.id)) throw new HttpError(400, "answers", "한 질문에는 답 하나를 보내 주세요.");
      const answer = typeof row.answer === "string" ? row.answer.replace(/\s+/g, " ").trim() : "";
      if (!answer || answer.length > DRAFT_LIMITS.answer) throw new HttpError(400, "answer", `답은 1~${DRAFT_LIMITS.answer}자로 적어 주세요.`);
      answers.set(question.id, answer);
      lines.push(`「${question.text}」 → ${answer}`);
    }
    const { hash: _hash, at: _at, by: _by, readiness, ...draft } = current.revision;
    const next: ProposalDraft = { ...draft, openQuestions: draft.openQuestions.map((entry) => (answers.has(entry.id) ? { ...entry, answer: answers.get(entry.id)!, answeredBy: "person" as const, answerPlace: place } : entry)) };
    const person: RequestActor = { kind: "person" };
    let result;
    try {
      result = this.options.store.append(id, next, readiness, person, this.now(), (now) => {
        if (!OPEN_STATES.has(now.state)) throw new Closed(closedLine(now));
        if (this.options.store.current(id)?.revision.hash !== current.revision.hash) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      });
    } catch (error) {
      if (error instanceof Closed) throw new HttpError(409, "proposal_closed", error.message);
      if (error instanceof RevisionLimit) throw new HttpError(409, "proposal_revisions", error.message);
      throw error;
    }
    this.changed(id, record.workId ?? null);
    // The creator writes the plan; it hears the answer as the person's words (best effort: the revision is kept either way).
    if (record.creatorSessionId && result.appended) {
      const told = `질문에 답했습니다. ${lines.join("\n")}`;
      void this.options.send(record.creatorSessionId, `answer-${id}-${result.number}`, told, `${told}\n이 답에 맞게 작전지도를 workbench-bot propose 로 다시 써 주세요(같은 질문 id에 이 답을 그대로 두세요).`).catch(() => undefined);
    }
    return { proposal: this.options.store.get(id)!, hash: result.revision.hash };
  }

  /**
   * Approves exactly the revision with `hash`. Only the newest revision's hash is taken (an older one: 409 with
   * PROPOSAL_CHANGED); the same approval twice answers the same result. Open questions without an answer block it
   * unless the person chose 그대로 진행 (`proceed`). Nothing is provisioned here: unit B3 keys on `provisionId`.
   */
  async approveReview(id: string, hash: unknown, review: unknown, options: import("@workbench/contracts").TeamReviewOptions,
    precheck: (hash: string) => void, reserve: () => void, proceed: boolean): Promise<ProposalApproval> {
    const record = this.record(id);
    const base = this.options.store.revisions(id).find(entry => entry.hash === hash);
    // 0.6.4 E3: an expert's plan has no team to review — it is approved as it is, from any place (no PC-only refusal).
    if (base?.kind === "new_expert") return this.approve(id, hash, proceed);
    if (!record.creatorSessionId || this.reentryOf(id)) throw new HttpError(409, "team_review", "팀 구성 검토는 크리에이터가 쓴 새 팀의 작전지도에만 있습니다. 작전지도 승인 카드에서 정해 주세요.");
    if (!base || isNoTeam(base)) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
    const draft = reviewedDraft(base, review, options, this.options.scrub, !record.approvedHash);
    const reviewedHash = revisionHash(draft);
    if (record.approvedHash) return this.approve(id, reviewedHash, proceed);
    const folder = this.options.works().get(record.workId ?? "")?.cwd ?? null;
    const { roles, items } = await this.readiness(draft, folder);
    return this.options.store.transaction(() => {
      const now = this.record(id);
      if (now.approvedHash) return this.approve(id, reviewedHash, proceed);
      if (!OPEN_STATES.has(now.state) || this.options.store.current(id)?.revision.hash !== hash) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      precheck(base.hash);
      const { revision } = this.options.store.append(id, { ...draft, roles }, items, { kind: "person" }, this.now(), () => undefined);
      const approval = this.approve(id, revision.hash, proceed);
      reserve();
      return approval;
    });
  }

  approve(id: string, hash: unknown, proceed = false): ProposalApproval {
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(400, "hash", "어느 판을 승인하는지 알 수 없습니다. 계획을 다시 열어 주세요.");
    this.record(id);
    this.refuseNoTeam(id, hash);
    const pid = provisionId(id, hash);
    const record = this.options.store.approve(id, hash, pid, this.now(), (now, current) => {
      // The same approval again (also once its provisioning started or finished: 0.5.7 B3) answers the same result.
      if ((now.state === "approved" || now.state === "provisioning" || now.state === "active") && now.approvedHash === hash) return;
      if (now.state === "approved" || now.state === "provisioning" || now.state === "active") throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      if (!OPEN_STATES.has(now.state)) throw new HttpError(409, "proposal_closed", closedLine(now));
      if (!current) throw new HttpError(409, "proposal_empty", "아직 계획이 없습니다.");
      if (current !== hash) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      const revision = this.options.store.current(id)!.revision;
      if (revision.kind === "new_expert") {
        // (C4) An expert plan: the expert part with at least one mission (roles and steps are empty for this kind).
        if (!revision.expert || !revision.expert.missions.length) throw new HttpError(409, "proposal_incomplete", "상시 임무가 정해지지 않아 승인할 수 없습니다.");
      } else if (!revision.roles.length || !revision.steps.length) throw new HttpError(409, "proposal_incomplete", "역할과 단계가 정해지지 않아 승인할 수 없습니다.");
      const open = revision.openQuestions.filter((question) => !question.answer);
      if (open.length && !proceed) throw new HttpError(409, "proposal_questions", `답하지 않은 질문이 ${open.length}개 있습니다. 답하거나 "그대로 진행"을 골라 주세요.`);
    });
    this.changed(id, record.workId ?? null);
    return { proposalId: id, hash: record.approvedHash!, provisionId: record.provisionId!, approvedAt: record.approvedAt!, state: record.state };
  }

  // ── 0.5.8 51d: a no-team answer (없애기 · 도구 하나) and the re-entries ──────────────────────────────

  /** The revision of `hash` (or the approved / newest one) is a no-team answer: nothing may be provisioned from it. */
  isNoTeamAnswer(id: string, hash?: string | null): boolean {
    const record = this.options.store.record(id);
    if (!record) return false;
    const want = hash ?? record.approvedHash ?? this.options.store.current(id)?.revision.hash ?? null;
    const revision = want ? this.options.store.revisions(id).find((entry) => entry.hash === want) : null;
    return Boolean(revision && revision.kind !== "new_expert" && isNoTeam(revision));
  }

  /** Approving (= making a team) is refused for a no-team answer; it is taken with `acceptNoTeam`. */
  refuseNoTeam(id: string, hash?: string | null) {
    if (this.isNoTeamAnswer(id, hash)) throw new HttpError(409, "no_team", NO_TEAM_REFUSAL);
  }

  /** Whether a proposal is a re-entry (its approved revision is applied by a later unit, never provisioned here). */
  reentryOf(id: string) { const record = this.options.store.record(id); return record && isReentry(record.entrance) ? record.entrance : null; }

  /**
   * 「이대로 받기」 for a no-team answer: bound to the revision's hash exactly like approving (an older hash: 409 with
   * PROPOSAL_CHANGED; open questions block unless 그대로 진행), kept as approved WITHOUT a provisioning id, and the line
   * 「이 일은 팀 없이: …」 written into the project note. Twice: the same result, the line once.
   */
  acceptNoTeam(id: string, hash: unknown, proceed = false): NoTeamAcceptance {
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(400, "hash", "어느 판을 받는지 알 수 없습니다. 계획을 다시 열어 주세요.");
    this.record(id);
    const record = this.options.store.approve(id, hash, null, this.now(), (now, current) => {
      if ((now.state === "approved" || now.state === "provisioning" || now.state === "active") && now.approvedHash === hash) return;
      if (now.state === "approved" || now.state === "provisioning" || now.state === "active") throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      if (!OPEN_STATES.has(now.state)) throw new HttpError(409, "proposal_closed", closedLine(now));
      if (!current) throw new HttpError(409, "proposal_empty", "아직 계획이 없습니다.");
      if (current !== hash) throw new HttpError(409, "proposal_changed", PROPOSAL_CHANGED);
      if (!this.isNoTeamAnswer(id, hash)) throw new HttpError(409, "team_plan", "팀을 꾸리는 계획입니다. 승인으로 진행해 주세요.");
      const revision = this.options.store.current(id)!.revision;
      const open = revision.openQuestions.filter((question) => !question.answer);
      if (open.length && !proceed) throw new HttpError(409, "proposal_questions", `답하지 않은 질문이 ${open.length}개 있습니다. 답하거나 "그대로 진행"을 골라 주세요.`);
    });
    const revision = this.options.store.revisions(id).find((entry) => entry.hash === hash)!;
    const line = `${NO_TEAM_LINE_PREFIX}${(revision.way?.instead ?? "").replace(/\s+/g, " ").trim()}`;
    const work = record.workId ? this.options.works().get(record.workId) : undefined;
    let written = false, problem: string | null = null;
    if (!work) problem = "이 계획의 프로젝트를 찾지 못해 노트에 적지 못했습니다.";
    else if (!this.options.writeNoTeam) problem = "프로젝트 노트에 적는 기능이 없습니다.";
    else {
      try { ({ written, problem } = this.options.writeNoTeam(work, { proposalId: id, hash, line, title: revision.title })); }
      catch (error) { problem = error instanceof Error ? error.message : String(error); }
    }
    this.changed(id, record.workId ?? null);
    return { proposalId: id, hash, state: record.state, line, written, problem };
  }

  private reentryDeps() {
    return { options: this.options, candidateLines: this.candidateLines, now: () => this.now(), changed: (proposalId: string | null, workId: string | null) => this.changed(proposalId, workId), plan: (proposalId: string, revision: ProposalRevision, number: number) => this.plan(proposalId, revision, number) };
  }

  decline(id: string): ProjectProposal {
    const record = this.record(id);
    if (record.state === "declined") return this.options.store.get(id)!;
    if (!OPEN_STATES.has(record.state)) throw new HttpError(409, "proposal_closed", closedLine(record));
    this.options.store.setState(id, "declined", this.now(), null);
    this.changed(id, record.workId ?? null);
    return this.options.store.get(id)!;
  }

  /** 나중에: not waiting until `until` (default a day). */
  snooze(id: string, until?: unknown): ProjectProposal {
    const record = this.record(id);
    if (!OPEN_STATES.has(record.state)) throw new HttpError(409, "proposal_closed", closedLine(record));
    const now = this.now();
    const when = typeof until === "number" && Number.isSafeInteger(until) && until > now && until < now + 90 * 86_400_000 ? until : now + 86_400_000;
    this.options.store.setState(id, record.state, now, when);
    this.changed(id, record.workId ?? null);
    return this.options.store.get(id)!;
  }
}

class Closed extends Error {}

/** 0.5.8 51d: approving a no-team answer (it would make a team of nobody). */
export const NO_TEAM_REFUSAL = "이 계획은 팀 없이 끝나는 답이라 만들 팀이 없습니다. 「이대로 받기」로 프로젝트 노트에 남겨 주세요.";

const STATE_WORD: Record<ProjectProposal["state"], string> = {
  draft: "쓰는 중", offered: "제안함", interviewing: "묻고 쓰는 중", approved: "승인됨", provisioning: "만드는 중", active: "진행 중",
  declined: "거절됨", expired: "기한 지남", superseded: "새 제안으로 바뀜",
};

function closedLine(record: { state: ProjectProposal["state"] }): string {
  if (record.state === "approved" || record.state === "provisioning" || record.state === "active") return "승인한 제안은 더 고칠 수 없습니다. 바꾸려면 새로 시작해 주세요.";
  return `이 제안은 ${STATE_WORD[record.state]} 상태라 더 고칠 수 없습니다.`;
}

function readinessLines(items: ReadinessItem[]): string[] {
  if (!items.length) return [];
  return ["실행 준비 상태:", ...items.map((item) => (item.ok ? `- 됨: ${item.label}` : `- 안 됨: ${item.label}${item.detail ? ` — ${item.detail}` : ""}${item.fix ? ` → ${item.fix}` : ""}`))];
}

function questionLines(revision: ProposalRevision): string[] {
  const open = revision.openQuestions.filter((question) => !question.answer);
  const answered = revision.openQuestions.filter((question) => question.answer);
  return [
    `답을 기다리는 질문: ${open.length}개${open.length ? ` (${open.map((question) => question.id).join(", ")})` : ""}`,
    ...answered.filter((question) => question.answeredBy === "person").map((question) => `- 사람이 화면에서 답함: ${question.id} → ${shownArg(question.answer!, 200)}`),
  ];
}
