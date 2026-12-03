import { createHash } from "node:crypto";
import type { ApprovalGrant, GrantUsage, MissionRun, UsageWindow } from "@workbench/contracts";
import { USAGE_PAUSE_PERCENT } from "../links.ts";

// 한도와 고리 끊기 (0.5.7 F1, plan § 5 F1, R5 "수시로 꾸준히, 계속 루프는 아님"): the RULES, no model, no state. The services
// (missions.ts, run-service.ts, sessions.ts, resources/) hold the state and ask these.
//
// Numbers (each justified where it is defined):
//   runs per day        the grant's `maxRunsPerDay` (a mission's own read / draft grant: 24 = once an hour, all day)
//   at once             one mission run per expert; a wake that comes while one runs is folded into ONE pending wake
//   5-hour usage        held from 90 % — the same number 세션 잇기 pauses at (links.ts USAGE_PAUSE_PERCENT, reused)
//   repeat              the same request text 3 times in 30 minutes from a sender that is not a person; the 4th is refused
//   chain               inside one chain (one root), the same text handed over twice; the third is refused
//   team rework         a step sent back for rework 3 times; the 4th send-back waits for the person
//   quiet missions      3 runs in a row that said nothing new, each < 1 hour after the one before → the next automatic
//                       wake waits 1 hour after the last run; 2 h, 4 h … up to 24 h while it goes on

/** The 5-hour usage from which unattended work does not START (the link rule's number, not a second one). */
export const USAGE_HOLD_PERCENT = USAGE_PAUSE_PERCENT;
/** The window the engines report it in (claude.ts / codex.ts label). */
export const USAGE_WINDOW_LABEL = "5시간";
/** When an engine says it is full but not when it frees: look again after this. */
export const USAGE_RETRY_MS = 30 * 60_000;

/**
 * Repeat guard: 3 identical requests in 30 minutes. Three, because a person's own schedule-like follow-ups ("다시 봐 줘")
 * legitimately come twice; thirty minutes, because an engine loop repeats within seconds to minutes, while the same
 * question asked again after half an hour is usually a new situation.
 */
export const REPEAT_WINDOW_MS = 30 * 60_000;
export const REPEAT_ALLOWED = 3;
/** Inside ONE chain (same root): the same text may be handed over twice; the third hand-over is a ping-pong. */
export const CHAIN_REPEAT_ALLOWED = 2;
/** A team step sent back for rework this many times waits for the person before the next send-back. */
export const REWORK_ALLOWED = 3;
/** Quiet missions: runs in a row, each this soon after the one before; then the gap starts at 1 h and doubles to 24 h. */
export const QUIET_RUNS = 3;
export const QUIET_UNDER_MS = 60 * 60_000;
export const QUIET_FIRST_MS = 60 * 60_000;
export const QUIET_MAX_MS = 24 * 60 * 60_000;

const pad2 = (value: number) => String(value).padStart(2, "0");

/** A time as a person reads it: "14시 05분", or "12월 3일 14시 05분" when it is not today. */
export function clockLine(at: number, now: number): string {
  const date = new Date(at), today = new Date(now);
  const time = `${date.getHours()}시 ${pad2(date.getMinutes())}분`;
  return date.toDateString() === today.toDateString() ? time : `${date.getMonth() + 1}월 ${date.getDate()}일 ${time}`;
}

/** Local midnight before `at` (the day runs are counted in). */
export function dayStart(at: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

// ── 5-hour usage ────────────────────────────────────────────────────────────────────────────────

export type UsageFull = { percent: number; resetsAt: number | null };

/** The engine's 5-hour window at / over the hold number and not yet reset; null: work may start. */
export function usageFull(windows: readonly UsageWindow[], now: number): UsageFull | null {
  const window = windows.find((entry) => entry.label === USAGE_WINDOW_LABEL && entry.usedPercent !== null);
  if (!window || window.usedPercent! < USAGE_HOLD_PERCENT) return null;
  if (window.resetsAt !== null && window.resetsAt <= now) return null;
  return { percent: window.usedPercent!, resetsAt: window.resetsAt };
}

/** When to look again: the reset time, or a while from now when the engine did not say. */
export const usageUntil = (full: UsageFull, now: number) => full.resetsAt ?? now + USAGE_RETRY_MS;

export function usageLine(full: UsageFull, now: number): string {
  return full.resetsAt !== null
    ? `사용 한도가 거의 찼습니다(5시간 사용량 ${Math.round(full.percent)}%). ${clockLine(full.resetsAt, now)}에 풀립니다.`
    : `사용 한도가 거의 찼습니다(5시간 사용량 ${Math.round(full.percent)}%). 풀리는 시각을 알 수 없어 ${clockLine(now + USAGE_RETRY_MS, now)}에 다시 봅니다.`;
}

// ── the repeat guard ────────────────────────────────────────────────────────────────────────────

/** The text a repeat is judged on: Unicode NFC, spaces folded, case folded. */
export function normalised(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 0.5.8 rule 10: a question as compared with the ones already answered (case, spaces and the closing marks folded). One rule for members' questions (run-service) and the creator's (plan-guard). */
export const questionKey = (text: string) => normalised(text).replace(/[\s?？.!。…]+$/u, "");
export const textKey = (text: string) => createHash("sha256").update(normalised(text)).digest("hex").slice(0, 32);

/** A request already in a conversation (its user item or its place in the queue), as the guard counts it. */
export type Earlier = { text: string; at: number; person: boolean };

/** How many requests from senders that are not a person carried the same text within the window. */
export function repeats(earlier: readonly Earlier[], text: string, now: number): number {
  const key = normalised(text);
  return earlier.filter((entry) => !entry.person && now - entry.at < REPEAT_WINDOW_MS && normalised(entry.text) === key).length;
}

export const REPEAT_LINE = `같은 요청이 ${REPEAT_WINDOW_MS / 60_000}분 안에 ${REPEAT_ALLOWED}번 들어와 더 보내지 않았습니다. 되풀이되는 것 같습니다. 사람이 확인한 뒤 직접 보내 주세요.`;
export const CHAIN_REPEAT_LINE = "같은 요청이 AI끼리 오가며 되풀이되어 더 넘기지 않았습니다. 사람이 확인한 뒤 직접 보내 주세요.";
export const TEAM_REPEAT_LINE = `같은 요청이 ${REPEAT_ALLOWED}번 반복됐습니다. 고리처럼 도는 것 같아 보내지 않았습니다.`;
export const REWORK_LINE = (reviewer: string, worker: string, count: number) =>
  `같은 요청이 ${count}번 반복됐습니다: 「${reviewer}」가 「${worker}」의 일을 ${count}번 되돌렸습니다. 고리처럼 도는 것 같아 더 되돌리지 않았습니다.`;

// ── quiet missions ──────────────────────────────────────────────────────────────────────────────

/**
 * The lengthened interval of a mission whose recent runs said nothing new (`nothingNew`), or null. `runs`: newest first.
 * Only SENT runs count (skipped / refused / postponed rows are not runs); the streak is the newest sent runs in a row
 * with `nothingNew`, each less than an hour after the one before it.
 */
export function quietGap(runs: readonly MissionRun[]): { gapMs: number; runs: number; last: number } | null {
  const sent = runs.filter((run) => run.status === "sent");
  let streak = 0;
  for (let index = 0; index < sent.length; index += 1) {
    const run = sent[index]!;
    if (run.nothingNew !== true) break;
    const before = sent[index + 1];
    streak += 1;
    if (!before || before.nothingNew !== true || run.at - before.at >= QUIET_UNDER_MS) break;
  }
  if (streak < QUIET_RUNS) return null;
  return { gapMs: Math.min(QUIET_MAX_MS, QUIET_FIRST_MS * 2 ** (streak - QUIET_RUNS)), runs: streak, last: sent[0]!.at };
}

export const quietLine = (quiet: { gapMs: number; runs: number }) =>
  `새로 알릴 것이 없는 살펴보기가 ${quiet.runs}번 잇달아 1시간 안에 이어져, 저절로 깨우는 간격을 ${Math.round(quiet.gapMs / 3_600_000)}시간으로 늘렸습니다.`;

// ── budgets ─────────────────────────────────────────────────────────────────────────────────────

export const BUDGET_WAKE_LINE = (perDay: number) => `오늘 한도를 다 써서 깨우지 않았습니다 (${perDay}번).`;
export const PERSON_TODAY_LINE = (count: number) => `오늘 ${count}번째 입니다.`;
export const FOLDED_LINE = "앞의 살펴보기가 아직 끝나지 않아, 끝나면 한 번 살펴보도록 모아 두었습니다.";
export const OVERRULE_DECISION = "한도를 넘겨 한 번 더 보내도록 함";

/**
 * What the broker is told: counts never above the budget's own numbers. The gate before a dispatch is where a budget
 * is enforced (the team's and the missions'); a dispatch a PERSON let go past it once (이어서 하기, 지금 살펴보기) must not
 * make the broker hold every tool request of that very run as "over budget" (policy-decide.ts compares with `>`).
 */
export function clampUsage(usage: GrantUsage, budget: Pick<ApprovalGrant["budget"], "maxRunsPerDay" | "maxConcurrent" | "maxSteps"> | null | undefined): GrantUsage {
  if (!budget) return usage;
  return { runsToday: Math.min(usage.runsToday, budget.maxRunsPerDay), concurrent: Math.min(usage.concurrent, budget.maxConcurrent), steps: Math.min(usage.steps, budget.maxSteps) };
}

// ── hub deliveries (F3) ─────────────────────────────────────────────────────────────────────────

/**
 * The wait keys a signed hub event answers (`workbench-team wait --key`; keys are `[\w.:@-]`, so a source's `/` is
 * also written `:`): its source (`owner/repo` → `owner:repo`), source + type (`owner:repo:issues`), connector kind +
 * source (`github:owner:repo`). Case as the source gives it.
 */
export function hubWaitKeys(event: { kind: string; source: string; eventType: string }): string[] {
  const keys = new Set<string>();
  for (const source of [event.source, event.source.replace(/\//g, ":")]) {
    keys.add(source);
    keys.add(`${source}:${event.eventType}`);
    keys.add(`${event.kind}:${source}`);
  }
  return [...keys].filter((key) => /^[\w.:@-]{1,120}$/.test(key));
}
