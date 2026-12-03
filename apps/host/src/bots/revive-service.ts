import { join } from "node:path";
import { REVIVE_LIMITS, type Expert, type ExpertTalkSettings, type ProjectProposal, type ReviveNever, type RevivedNote, type Talk, type TalkTopic, type WorkflowRun } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { AskStore } from "./ask-store.ts";
import { inviteDecision } from "./talk-rules.ts";
import { matchNote, noteFields, oldEnough, quoteLines, rank, reasonKey, termsOf, whySentence, type Candidate, type Term } from "./revive-rules.ts";
import { readVault, type VaultReader } from "./revive-vault.ts";

// 되살리기 (0.5.8 unit 54b, plan D6). The gateway makes `old_note` topics BY RULE from the connected vault (revive-rules.ts)
// and hands them to the talk unit, which invites exactly as it invites every topic (talk-rules.ts: the person's frequency,
// one open invitation per expert, three days to lapse, the attention number for the messenger, counted as 시스템이 먼저
// 꺼낸 말 by the ledger's system source). Nothing is written in the vault: no index, no mark, no front matter.
//
// When it looks: in the minute's tick, for an active expert whose frequency is not 부를 때만, only when an invitation could
// go now (no topic of the expert offered or invited, and the frequency's window has room — the talk's own rule asked
// beforehand), and at most once every REVIVE_LIMITS.lookEveryHours. So the vault is read only when its answer can be used,
// and a note is never burnt on a topic nobody would see. The person may also ask (「옛 노트 하나 꺼내 보기」): always invited,
// not counted against the number, like 「지금 이야깃거리 하나」.

export type ReviveDeps = {
  store: AskStore;
  vault: VaultReader;
  experts: { list(): Expert[]; get(id: string): Expert | null };
  talk: {
    settings(expertId: string): ExpertTalkSettings;
    topics(expertId: string): TalkTopic[];
    talks(expertId: string): Talk[];
    mine(talk: Talk): string[];
    /** The 줄거리 files of the expert's talks (subject, text). */
    threads(expert: Expert): { name: string; text: string }[];
    offerByRule(expertId: string, input: { title: string; body: string; evidence: TalkTopic["evidence"]; note: RevivedNote; origin: "rule" | "asked" }): TalkTopic;
    setAside(topicId: string): TalkTopic;
    topic(topicId: string): TalkTopic | null;
  };
  runs: () => WorkflowRun[];
  proposal: (id: string) => ProjectProposal | null;
  now?: () => number;
};

const DAY = 86_400_000;

export class ReviveService {
  private readonly deps: ReviveDeps;
  constructor(deps: ReviveDeps) { this.deps = deps; }
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** The words of what the person works on now, for one expert (the rule in revive-rules.ts). */
  terms(expert: Expert): Term[] {
    const now = this.now();
    const sources: { kind: Term["source"]; phrase: string; text: string }[] = [];
    for (const run of this.deps.runs()) {
      const open = run.state !== "done" && run.state !== "cancelled";
      if (!open && !(run.endedAt && now - run.endedAt <= REVIVE_LIMITS.recentDays * DAY)) continue;
      const proposal = run.proposalId ? this.deps.proposal(run.proposalId) : null;
      const plan = proposal?.revisions.find((revision) => revision.hash === proposal.approvedHash) ?? proposal?.revisions.at(-1) ?? null;
      const phrase = `${open ? "진행 중인" : "지난"} 일감 「${run.title}」`;
      sources.push({ kind: "run", phrase, text: run.title });
      sources.push({ kind: "run", phrase, text: [run.goal, plan?.goal ?? "", ...(plan?.steps ?? []).flatMap((step) => [step.role, step.instruction])].join("\n") });
    }
    for (const thread of this.deps.talk.threads(expert)) sources.push({ kind: "thread", phrase: `줄거리 「${thread.name}」`, text: thread.text });
    for (const talk of this.deps.talk.talks(expert.id)) {
      if (now - talk.createdAt > 7 * DAY) continue;
      sources.push({ kind: "talk", phrase: "이번 주 커피챗에서 내가 한 말", text: this.deps.talk.mine(talk).join("\n") });
    }
    return termsOf(sources);
  }

  /** Every candidate of the vault for these words, ranked (a bounded, read-only look). */
  candidates(terms: readonly Term[]): Candidate[] {
    if (!terms.length) return [];
    const now = this.now(), found: Candidate[] = [];
    for (const note of readVault(this.deps.vault).notes) {
      if (this.deps.store.never(note.path)) continue;
      const fields = noteFields(note.name, note.text, note.mtime);
      if (!oldEnough(fields.date, now)) continue;
      const match = matchNote(fields, terms);
      if (match) found.push({ path: note.path, name: note.name, date: fields.date!, score: match.score, hits: match.hits, fields });
    }
    return rank(found);
  }

  /** The first (note, reason) never offered: the note, its first new reason. */
  pick(candidates: readonly Candidate[], open: ReadonlySet<string> = new Set()): { candidate: Candidate; hit: Candidate["hits"][number] } | null {
    for (const candidate of candidates) {
      // A note already waiting as a topic (offered or invited) is not offered a second time meanwhile.
      if (open.has(candidate.path)) continue;
      const hit = candidate.hits.find((entry) => !this.deps.store.offered(candidate.path, reasonKey(entry)));
      if (hit) return { candidate, hit };
    }
    return null;
  }

  /** Look for one old note for an expert and offer it as a topic (the talk unit invites by its rules). Null: none found. */
  look(expertId: string, asked: boolean): TalkTopic | null {
    const expert = this.deps.experts.get(expertId);
    if (!expert) throw new HttpError(404, "expert_missing", "전문가를 찾지 못했습니다.");
    if (expert.state === "retired") throw new HttpError(409, "expert_retired", "퇴역한 전문가입니다.");
    const now = this.now();
    this.deps.store.setLooked(expert.id, now);
    const waiting = new Set(this.deps.talk.topics(expert.id).filter((topic) => (topic.state === "offered" || topic.state === "invited") && topic.lapseAt > now && topic.note).map((topic) => topic.note!.path));
    const chosen = this.pick(this.candidates(this.terms(expert)), waiting);
    if (!chosen) return null;
    const { candidate, hit } = chosen;
    const root = this.deps.vault.root();
    const note: RevivedNote = {
      path: candidate.path, name: candidate.name, date: candidate.date, lines: quoteLines(candidate.fields, hit.word),
      why: whySentence(hit, candidate.date), term: hit.word, field: hit.field, source: hit.term.source,
    };
    const topic = this.deps.talk.offerByRule(expert.id, {
      // The kind label already says 「옛 노트」 on every row (「… · 옛 노트: 「이름」 (날짜)」).
      title: `「${candidate.name.slice(0, 60)}」 (${candidate.date})`,
      body: `${note.why} ${candidate.date}에 쓴 이 노트에서 몇 줄을 그대로 옮겨 둡니다. 그때와 지금 무엇이 달라졌는지 이야기해 볼까요?`,
      evidence: [{ name: `노트 「${candidate.name}」 (${candidate.date})`, ref: root ? join(root, candidate.path) : null }],
      note, origin: asked ? "asked" : "rule",
    });
    this.deps.store.markOffered(candidate.path, reasonKey(hit), expert.id, topic.id, now);
    return topic;
  }

  /** The minute's look (see the file head). */
  tick(): TalkTopic[] {
    if (!this.deps.vault.root()) return [];
    const now = this.now(), made: TalkTopic[] = [];
    for (const expert of this.deps.experts.list()) {
      if (expert.state !== "active") continue;
      const settings = this.deps.talk.settings(expert.id);
      if (settings.frequency === "on_call") continue;
      const last = this.deps.store.lookedAt(expert.id);
      if (last !== null && now - last < REVIVE_LIMITS.lookEveryHours * 3_600_000) continue;
      const topics = this.deps.talk.topics(expert.id);
      if (topics.some((topic) => (topic.state === "offered" || topic.state === "invited") && now < topic.lapseAt)) continue;
      if (!inviteDecision({ origin: "rule", id: "" }, settings, topics, now).invite) continue;
      try { const topic = this.look(expert.id, false); if (topic) made.push(topic); } catch (error) { console.error("revive:", error instanceof Error ? error.message : error); }
    }
    return made;
  }

  /** 「이 노트는 꺼내지 않기」: remembered for good; the topic is set aside (nothing else changes). */
  never(topicId: string): ReviveNever {
    const topic = this.deps.talk.topic(topicId);
    const path = topic?.note?.path ?? this.deps.store.noteOfTopic(topicId);
    if (!topic || !path) throw new HttpError(404, "topic_missing", "옛 노트 이야깃거리를 찾지 못했습니다.");
    const at = this.now();
    this.deps.store.markNever(path, topic.note?.name ?? path, at);
    if (topic.state === "offered" || topic.state === "invited") this.deps.talk.setAside(topicId);
    return { path, name: topic.note?.name ?? path, at };
  }

  nevers(): ReviveNever[] { return this.deps.store.nevers(); }
}
