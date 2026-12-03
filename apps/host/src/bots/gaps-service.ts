import { randomUUID } from "node:crypto";
import {
  CANDIDATE_LIMIT, GAPS_HEADING, GAP_KIND_LABEL, type GapItem, type GapKind, type GapStep, type GapsPage, type HandEvent, type LedgerItem, type Received, type WorkflowRun,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { HandonStore } from "./bundle-store.ts";
import { forEngine } from "./text-guard.ts";

// 막힌 자리가 설명의 빈자리 (0.5.8 unit 55b, E3). For a project whose team plan ran more than once, or whose team came in
// a bundle: BY RULE, from what already happened — the members' questions the person answered and the cards the person
// decided (the ledger's items, 51e), and the person's hands on a step (53a: took over, 「이 단계 다시」 with a sentence,
// corrected hand-overs, restored attempts, given back, any "왜" line) — a list per step: what happened and the person's own
// words. Nothing new to fill in; nothing is written into a note or a plan by itself. An item can be offered as a candidate
// line for the next amendment (stored here; a re-entry creator receives the waiting ones as material lines — applying them
// is the creator's and the person's). The page as Markdown holds only what is on the page: the receiver may hand it back to
// the giver THEMSELVES — Workbench sends it nowhere.

const HAND_KINDS: Partial<Record<HandEvent["kind"], GapKind>> = { took_over: "took_over", again: "again", handover_edited: "handover_edited", restored: "restored", given_back: "given_back" };
const CARD_KINDS = new Set(["needs_check", "step_failed", "limit_budget", "limit_repeat", "limit_usage"]);

export type GapsDeps = {
  store: HandonStore;
  runs: (workId: string) => WorkflowRun[];
  ledger: (runId: string) => { items: LedgerItem[] } | null;
  works: () => ReadonlyMap<string, { id: string; title: string }>;
  receivedOf: (proposalId: string | null) => Received | null;
  /** The day of a time, as the person reads it (YYYY-MM-DD). */
  dayOf?: (at: number) => string;
  now?: () => number;
  /** The secret scan (candidate lines reach an engine: hidden characters out first, then the scan — `forEngine`). */
  scrub?: (text: string) => string;
};

const localDay = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const oneLine = (text: string, limit: number) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > limit ? `${line.slice(0, limit - 1)}…` : line; };

export class Gaps {
  private readonly deps: GapsDeps;
  constructor(deps: GapsDeps) { this.deps = deps; }
  private now() { return this.deps.now?.() ?? Date.now(); }

  /** Which runs the page is about, and why: the plans run more than once, and the plans that came in a bundle. */
  private scope(workId: string): { runs: WorkflowRun[]; reason: GapsPage["reason"] } {
    const runs = this.deps.runs(workId);
    const byPlan = new Map<string, WorkflowRun[]>();
    for (const run of runs) { const key = run.proposalId ?? `team:${run.teamId}`; byPlan.set(key, [...(byPlan.get(key) ?? []), run]); }
    const received = runs.filter((run) => this.deps.receivedOf(run.proposalId));
    const repeated = [...byPlan.values()].filter((group) => group.length > 1).flat();
    const chosen = [...new Set([...received, ...repeated])].sort((a, b) => a.createdAt - b.createdAt);
    return { runs: chosen, reason: received.length ? "received" : repeated.length ? "repeated" : null };
  }

  private items(run: WorkflowRun): GapItem[] {
    const out: GapItem[] = [];
    const role = (seq: number | null) => run.steps.find((step) => step.seq === seq)?.role ?? "팀원";
    const push = (item: Omit<GapItem, "key" | "runId" | "runTitle" | "candidate">) =>
      out.push({ ...item, key: `${run.id}:${item.stepSeq}:${item.kind}:${item.at}`, runId: run.id, runTitle: run.title, candidate: false });
    for (const item of this.deps.ledger(run.id)?.items ?? []) {
      if (item.stepSeq === null) continue;
      if (item.unit === "answered_question" && item.kind === "member") push({ at: item.at, stepSeq: item.stepSeq, role: role(item.stepSeq), kind: "question", what: oneLine(item.target ?? item.label, 300), words: item.answer ? oneLine(item.answer, 400) : null });
      else if (item.unit === "decided_card" && item.kind === "hold") push({ at: item.at, stepSeq: item.stepSeq, role: role(item.stepSeq), kind: "hold", what: oneLine(item.target ?? item.label, 300), words: item.answer ? oneLine(item.answer, 400) : null });
      else if (item.unit === "decided_card" && CARD_KINDS.has(item.kind)) push({ at: item.at, stepSeq: item.stepSeq, role: role(item.stepSeq), kind: "card", what: oneLine(item.label, 300), words: item.answer ? oneLine(item.answer, 400) : null });
    }
    for (const step of run.steps) for (const event of step.hands ?? []) {
      const kind = HAND_KINDS[event.kind] ?? (event.why ? "why" : null);
      if (!kind) continue;
      const words = [event.note, event.why].filter((entry): entry is string => Boolean(entry && entry.trim())).map((entry) => oneLine(entry, 400)).join(" · ") || null;
      push({ at: event.at, stepSeq: step.seq, role: step.role ?? "팀원", kind, what: GAP_KIND_LABEL[kind], words });
    }
    return out;
  }

  page(workId: string): GapsPage {
    const work = this.deps.works().get(workId);
    if (!work) throw new HttpError(404, "work_missing", "프로젝트를 찾지 못했습니다.");
    const { runs, reason } = this.scope(workId);
    const offered = new Map(this.deps.store.candidates(workId).map((entry) => [entry.key, entry]));
    const steps = new Map<number, GapStep>();
    for (const run of runs) for (const item of this.items(run)) {
      const step = steps.get(item.stepSeq) ?? { seq: item.stepSeq, role: item.role, items: [] };
      step.items.push({ ...item, candidate: offered.has(item.key) });
      steps.set(item.stepSeq, step);
    }
    const list = [...steps.values()].sort((a, b) => a.seq - b.seq).map((step) => ({ ...step, items: step.items.sort((a, b) => a.at - b.at) }));
    const candidates = [...offered.values()].map((entry) => entry.line);
    return { workId, title: work.title, reason, runs: runs.length, steps: list, candidates, markdown: this.markdown(work.title, reason, runs.length, list, candidates) };
  }

  private markdown(title: string, reason: GapsPage["reason"], runs: number, steps: GapStep[], candidates: string[]): string {
    const day = this.deps.dayOf ?? localDay;
    const out = [`# ${GAPS_HEADING} — ${title}`, ""];
    out.push(reason === "received" ? `건네받은 팀이 일한 기록(일감 ${runs}개)에서 규칙으로 모았습니다. 사람이 멈춰야 했던 자리입니다.` : reason === "repeated" ? `같은 계획을 다시 돌린 기록(일감 ${runs}개)에서 규칙으로 모았습니다. 사람이 멈춰야 했던 자리입니다.` : "다시 돌리거나 건네받은 계획이 아직 없습니다.", "");
    if (reason && !steps.length) out.push("사람이 멈춘 자리가 없었습니다.", "");
    for (const step of steps) {
      out.push(`## ${step.seq}단계 · ${step.role}`, "");
      for (const item of step.items) out.push(`- ${day(item.at)} · ${GAP_KIND_LABEL[item.kind]}${item.what !== GAP_KIND_LABEL[item.kind] ? `: ${item.what}` : ""}${item.words ? ` — 내 말: 「${item.words}」` : ""}`);
      out.push("");
    }
    if (candidates.length) out.push("## 역할 노트 · 단계 설명에 넣을 후보", "", ...candidates.map((line) => `- ${line}`), "");
    return out.join("\n");
  }

  /** 「역할 노트 · 단계 설명에 넣을 후보로」: the item becomes a candidate line (nothing is written into a note). */
  offer(workId: string, key: unknown): GapsPage {
    if (typeof key !== "string") throw new HttpError(400, "gap_key", "어느 자리인지 알려 주세요.");
    const page = this.page(workId);
    const item = page.steps.flatMap((step) => step.items).find((entry) => entry.key === key);
    if (!item) throw new HttpError(404, "gap_missing", "그 자리를 찾지 못했습니다. 다시 열어 주세요.");
    const candidates = this.deps.store.candidates(workId);
    if (candidates.some((candidate) => candidate.key === key)) return page;
    if (candidates.filter((candidate) => candidate.sentAt === null).length >= CANDIDATE_LIMIT) throw new HttpError(409, "gap_full", `후보는 ${CANDIDATE_LIMIT}줄까지입니다. 계획을 고칠 때 넘긴 뒤 더 고를 수 있습니다.`);
    const line = forEngine(oneLine(`${item.stepSeq}단계 「${item.role}」에서 설명이 모자람 — ${GAP_KIND_LABEL[item.kind]}${item.what !== GAP_KIND_LABEL[item.kind] ? `: ${item.what}` : ""}${item.words ? ` (사람의 말: ${item.words})` : ""}`, 600), this.deps.scrub ?? ((text) => text));
    this.deps.store.addCandidate({ id: randomUUID(), workId, key, line, at: this.now() });
    return this.page(workId);
  }

  /**
   * The waiting candidate lines of a project for a re-entry creator's material. Review N1: they count as handed only when
   * `handed()` is called — after the creator really received them; a failed start leaves them waiting.
   */
  takeLines(workId: string): { lines: string[]; handed: (count: number) => void } {
    const waiting = this.deps.store.candidates(workId).filter((entry) => entry.sentAt === null);
    return { lines: waiting.map((entry) => `후보(사람이 고름): ${entry.line}`), handed: (count) => { if (count > 0) this.deps.store.markSent(waiting.slice(0, count).map((entry) => entry.id), this.now()); } };
  }
}
