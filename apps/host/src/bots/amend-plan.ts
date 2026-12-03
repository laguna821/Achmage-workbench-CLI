import {
  AMEND_FINISHED_LINE, PLAN_USE_LABEL, STEP_STATE_LABEL,
  type AmendChange, type GrantDiff, type GrantDraft, type OutsideEffect, type ProposalRevision, type ProposalStep, type Team, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";

// 0.5.8 unit 55a (B3): what an approved amended revision changes in a live run — BY RULE, no model. Pure functions only:
// the diff the card shows (바뀌는 것, old → new per step), the grant compared with the grant in force (넓어지는 줄 · 좁아지는
// 줄), and the step list the run will have once applied. Finished steps are never touched (rule 3, HC-04): they keep their
// record byte for byte, whatever the new revision says about them.

const FINAL = new Set(["verified", "skipped"]);
const one = (text: string, max = 80) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const KIND_WORD: Record<string, string> = { work: "일", review: "검토", verify: "확인" };

/** A step is finished: its result is kept as it is. */
export const finished = (step: Pick<WorkflowStep, "state">) => FINAL.has(step.state);
/** A step is in flight: started, not finished (dispatched, running, waiting, needs checking, sent back, taken over …). */
export const inFlight = (step: Pick<WorkflowStep, "state" | "startedAt">) => !FINAL.has(step.state) && step.startedAt !== null;

/** What identifies a step's content (what it does, who does it, with which tool and form). */
export function stepKey(step: { role?: string; kind: string; instruction: string; handsOver: string[]; tool?: unknown; resultForm?: unknown; rule?: unknown }): string {
  return JSON.stringify([step.role ?? "", step.kind, step.instruction.replace(/\s+/g, " ").trim(), step.handsOver, step.tool ?? null, step.resultForm ?? null]);
}
const runKey = (step: WorkflowStep) => stepKey({ role: step.role ?? "", kind: step.kind, instruction: step.instruction, handsOver: step.handsOver, ...(step.rule ? { rule: true } : {}) });
const planKey = (step: ProposalStep) => stepKey({ role: step.role, kind: step.kind, instruction: step.instruction, handsOver: step.handsOver });

export type Pair = { old: WorkflowStep | null; next: ProposalStep | null; same: boolean };

/**
 * Pairs the run's steps with the new revision's: first the same content (role, kind, instruction, hand-over), then what is
 * left at the same number. What is left of the run is removed; what is left of the revision is added.
 */
export function pairSteps(run: Pick<WorkflowRun, "steps">, revision: Pick<ProposalRevision, "steps">): Pair[] {
  const olds = [...run.steps].sort((a, b) => a.seq - b.seq);
  const news = [...revision.steps].sort((a, b) => a.seq - b.seq);
  const used = new Set<string>();
  const pairOf = new Map<ProposalStep, WorkflowStep>();
  for (const next of news) {
    const found = olds.find((old) => !used.has(old.id) && runKey(old) === planKey(next));
    if (found) { used.add(found.id); pairOf.set(next, found); }
  }
  const changed = new Map<ProposalStep, WorkflowStep>();
  for (const next of news) {
    if (pairOf.has(next)) continue;
    const found = olds.find((old) => !used.has(old.id) && old.seq === next.seq);
    if (found) { used.add(found.id); changed.set(next, found); }
  }
  const pairs: Pair[] = [];
  for (const next of news) {
    const same = pairOf.get(next);
    if (same) pairs.push({ old: same, next, same: true });
    else pairs.push({ old: changed.get(next) ?? null, next, same: false });
  }
  for (const old of olds) if (!used.has(old.id)) pairs.push({ old, next: null, same: false });
  return pairs;
}

export type PlanDiff = {
  pairs: Pair[];
  changes: AmendChange[];
  /** In-flight steps the revision changes or removes (the person's ONE choice; minus `autoStop`). */
  ask: WorkflowStep[];
  /** In-flight steps stopped without asking (질문을 바꾼다: the person already chose to change that step's question). */
  autoStop: WorkflowStep[];
  plan: string[];
  membersAdded: string[];
  membersRemoved: string[];
};

/** 바뀌는 것 by rule: every step old → new, finished steps as 그대로; and the plan-level lines. */
export function diffPlan(run: WorkflowRun, revision: ProposalRevision, team: Pick<Team, "members"> | null, options: { reframeStepId?: string | null } = {}): PlanDiff {
  const pairs = pairSteps(run, revision);
  const changes: AmendChange[] = [];
  const ask: WorkflowStep[] = [];
  const autoStop: WorkflowStep[] = [];
  const sameOrder = pairs.filter((pair) => pair.same && pair.old && pair.next);
  const rank = (list: number[]) => new Map(list.map((value, index) => [value, index]));
  const oldRank = rank([...sameOrder].map((pair) => pair.old!.seq).sort((a, b) => a - b));
  const newRank = rank([...sameOrder].map((pair) => pair.next!.seq).sort((a, b) => a - b));
  for (const pair of pairs) {
    const { old, next } = pair;
    const role = next?.role ?? old?.role ?? "팀원";
    const label = (seq: number, who: string) => `${seq}단계 「${one(who, 40)}」`;
    if (old && finished(old)) {
      const said = next && !pair.same ? ` — 새 판은 이 단계를 바꾸었지만 끝난 단계는 다시 돌지 않습니다` : !next ? " — 새 판에는 없지만 끝난 결과는 남습니다" : "";
      changes.push({ kind: "finished", seq: old.seq, newSeq: next?.seq ?? null, role: old.role ?? role, old: old.instruction, new: next?.instruction ?? null, line: `${label(old.seq, old.role ?? role)}: ${AMEND_FINISHED_LINE}${said}` });
      continue;
    }
    const flying = Boolean(old && inFlight(old));
    if (old && next && pair.same) {
      const moved = oldRank.get(old.seq) !== newRank.get(next.seq);
      changes.push(moved
        ? { kind: "moved", seq: old.seq, newSeq: next.seq, role, old: null, new: null, line: `순서: 「${one(role, 40)}」 ${old.seq}단계 → ${next.seq}단계`, ...(flying ? { inFlight: true } : {}) }
        : { kind: "same", seq: old.seq, newSeq: next.seq, role, old: null, new: null, line: `${label(old.seq, role)}: 그대로${flying ? `(${STEP_STATE_LABEL[old.state]}, 계속 갑니다)` : ""}`, ...(flying ? { inFlight: true } : {}) });
      continue;
    }
    if (old && next) {
      const kind = (old.role ?? "") !== next.role ? "member" : old.kind !== next.kind ? "kind" : "instruction";
      const line = kind === "member" ? `맡은 사람: ${old.seq}단계 「${one(old.role ?? "팀원", 40)}」 → 「${one(next.role, 40)}」`
        : kind === "kind" ? `단계 종류: ${label(old.seq, role)} ${KIND_WORD[old.kind] ?? old.kind} → ${KIND_WORD[next.kind] ?? next.kind}`
        : `지시: ${label(old.seq, role)} "${one(old.instruction)}" → "${one(next.instruction)}"`;
      changes.push({ kind, seq: old.seq, newSeq: next.seq, role, old: kind === "member" ? old.role ?? null : old.instruction, new: kind === "member" ? next.role : next.instruction, line, ...(flying ? { inFlight: true } : {}) });
    } else if (old) {
      changes.push({ kind: "removed", seq: old.seq, newSeq: null, role: old.role ?? "팀원", old: old.instruction, new: null, line: `단계 빠짐: ${label(old.seq, old.role ?? "팀원")} — ${one(old.instruction)}`, ...(flying ? { inFlight: true } : {}) });
    } else if (next) {
      changes.push({ kind: "added", seq: null, newSeq: next.seq, role: next.role, old: null, new: next.instruction, line: `단계 추가: ${next.seq}단계 「${one(next.role, 40)}」 — ${one(next.instruction)}` });
    }
    if (old && flying) (options.reframeStepId && old.id === options.reframeStepId ? autoStop : ask).push(old);
  }
  // The plan's own lines.
  const plan: string[] = [];
  if (one(run.goal, 600) !== one(revision.goal, 600)) plan.push(`목표: "${one(run.goal)}" → "${one(revision.goal)}"`);
  const before = run.doneCriteria.map((entry) => one(entry.text, 300));
  const after = revision.doneCriteria.map((entry) => one(entry, 300));
  for (const text of after) if (!before.includes(text)) plan.push(`완료 기준 추가: ${one(text)}`);
  for (const text of before) if (!after.includes(text)) plan.push(`완료 기준 빠짐: ${one(text)}`);
  if ((run.use ?? null) !== (revision.use ?? null)) plan.push(`쓰임: ${run.use ? PLAN_USE_LABEL[run.use] : "적지 않음"} → ${revision.use ? PLAN_USE_LABEL[revision.use] : "적지 않음"}`);
  const active = (team?.members ?? []).filter((member) => member.state === "active").map((member) => member.name);
  const roles = revision.roles.map((role) => role.name);
  const membersAdded = roles.filter((name) => !active.includes(name));
  const membersRemoved = active.filter((name) => !roles.includes(name));
  for (const name of membersAdded) plan.push(`팀원 추가: 「${one(name, 40)}」 — 새 대화를 만듭니다`);
  for (const name of membersRemoved) plan.push(`팀원 빠짐: 「${one(name, 40)}」 — 대화는 지우지 않고 「이 일감에서 빠짐」으로 남깁니다`);
  return { pairs, changes, ask, autoStop, plan, membersAdded, membersRemoved };
}

// ── the grant compared with the grant in force ──────────────────────────────────────────────────────────────

const EFFECT_WORD: Record<OutsideEffect, string> = { send_message: "메시지", send_email: "메일", publish: "게시", delete_outside: "바깥 삭제", purchase: "구매" };
const toolWord = (tool: string) => (tool === "workbench-peers" ? "같은 프로젝트 대화 읽기" : tool === "workbench-find" ? "찾기" : tool.startsWith("credential:") ? `비밀 보관함 항목 「${tool.slice(11)}」` : tool.startsWith("mcp:") ? `MCP 도구 ${tool.slice(4)}` : tool.startsWith("browser:") ? `브라우저 ${tool.slice(8)}` : `도구 ${tool}`);
const fetchRank = (fetch: GrantDraft["network"]["fetch"]) => (fetch === "none" ? 0 : fetch === "read" ? 2 : 1);

/**
 * Line by line, what the next grant allows that the grant in force does not (`widening`) and the other way (`narrowing`).
 * Every class of the grant is looked at: writing, reading, commands, the internet, tools, outside effects, engines, budget.
 */
export function grantDiff(inForce: GrantDraft, next: GrantDraft): GrantDiff {
  const widening: string[] = [], narrowing: string[] = [];
  const both = (a: readonly string[], b: readonly string[], word: (entry: string) => string) => {
    for (const entry of b) if (!a.includes(entry)) widening.push(word(entry));
    for (const entry of a) if (!b.includes(entry)) narrowing.push(word(entry));
  };
  const w0 = inForce.files.write, w1 = next.files.write;
  if (w0 === "project" && w1 !== "project") narrowing.push("프로젝트 폴더 안 어디에나 쓰기 → 정한 곳에만 쓰기");
  if (w0 !== "project" && w1 === "project") widening.push("프로젝트 폴더 안 어디에나 쓰기");
  if (w0 !== "project" && w1 !== "project") both(w0, w1, (path) => `쓰기: ${one(path, 120)}`);
  if (inForce.files.read !== next.files.read) (next.files.read === "anywhere" ? widening : narrowing).push("어디서나 파일 읽기");
  both(inForce.files.readPaths ?? [], next.files.readPaths ?? [], (path) => `프로젝트 밖 읽기: ${one(path, 120)}`);
  both(inForce.commands.allow, next.commands.allow, (line) => `묻지 않는 명령: ${one(line, 120)}`);
  const f0 = inForce.network.fetch, f1 = next.network.fetch;
  if (Array.isArray(f0) && Array.isArray(f1)) both(f0, f1, (host) => `인터넷 주소 읽기: ${one(host, 120)}`);
  else if (fetchRank(f1) > fetchRank(f0)) widening.push(f1 === "read" ? "인터넷 읽기(어느 공개 주소든)" : `인터넷 주소 읽기: ${(f1 as string[]).map((host) => one(host, 60)).join(", ")}`);
  else if (fetchRank(f1) < fetchRank(f0)) narrowing.push(f0 === "read" ? "인터넷 읽기(어느 공개 주소든)" : `인터넷 주소 읽기: ${(f0 as string[]).map((host) => one(host, 60)).join(", ")}`);
  both(inForce.tools, next.tools, toolWord);
  for (const effect of Object.keys(next.effects) as OutsideEffect[]) {
    const a = inForce.effects[effect] ?? "deny", b = next.effects[effect];
    if (a === b) continue;
    (b === "ask" ? widening : narrowing).push(`바깥으로 보내는 일의 초안: ${EFFECT_WORD[effect]}`);
  }
  both(inForce.engines, next.engines, (engine) => `엔진: ${engine === "claude" ? "Claude" : engine === "codex" ? "Codex" : engine === "gemini" ? "Gemini" : engine}`);
  const budget = (label: string, a: number, b: number) => { if (b > a) widening.push(`${label}: ${a} → ${b}`); else if (b < a) narrowing.push(`${label}: ${a} → ${b}`); };
  budget("동시에 일하는 수", inForce.budget.maxConcurrent, next.budget.maxConcurrent);
  budget("하루 요청 수", inForce.budget.maxRunsPerDay, next.budget.maxRunsPerDay);
  budget("단계 수", inForce.budget.maxSteps, next.budget.maxSteps);
  const e0 = inForce.budget.expiresAt, e1 = next.budget.expiresAt;
  if (e0 !== e1) {
    const later = e1 === null || (e0 !== null && e1 > e0);
    (later ? widening : narrowing).push(`허락 기한: ${e0 === null ? "없음" : new Date(e0).toISOString().slice(0, 10)} → ${e1 === null ? "없음" : new Date(e1).toISOString().slice(0, 10)}`);
  }
  return { widening, narrowing };
}

/** The same widening (as a set): an approval binds these exact lines. */
export const sameLines = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

// ── the step list once applied ─────────────────────────────────────────────────────────────────────────────

/** What happens to each run step: kept as is, replaced by a new step (`by` its planned step), or removed. */
export type StepPlan = {
  /** The final list in order: an existing step kept as is (`keep`), or a planned step to make (`make`, with what it replaces). */
  list: ({ keep: WorkflowStep } | { make: ProposalStep; replaces: WorkflowStep | null; seq: number; /** A step not started with the same content: its record stays (only its number may move). */ reuse?: WorkflowStep })[];
  /** Run steps removed (pending ones, and stopped in-flight ones the new plan does not have). */
  removed: WorkflowStep[];
  /** In-flight steps stopped (replaced or removed). */
  stopped: WorkflowStep[];
};

/**
 * The run's steps after the amendment: finished steps and in-flight steps that stay (same content, or kept by the
 * person's choice) first, in their order, with their records untouched; then the new revision's remaining steps in its
 * order (a stopped in-flight step's planned counterpart takes its place). `stop`: the in-flight run steps to stop.
 */
export function planSteps(diff: PlanDiff, stop: ReadonlySet<string>): StepPlan {
  const kept: WorkflowStep[] = [];
  const made: { make: ProposalStep; replaces: WorkflowStep | null; reuse?: WorkflowStep }[] = [];
  const removed: WorkflowStep[] = [], stopped: WorkflowStep[] = [];
  for (const { old, next, same } of diff.pairs) {
    if (old && finished(old)) { kept.push(old); continue; }
    if (old && inFlight(old)) {
      if (same || !stop.has(old.id)) { kept.push(old); continue; }
      stopped.push(old);
      if (next) made.push({ make: next, replaces: old });
      else removed.push(old);
      continue;
    }
    // Not started: the revision's step replaces it (the same content keeps its record, so its id stays).
    if (old && next && same) { made.push({ make: next, replaces: null, reuse: old }); continue; }
    if (old) removed.push(old);
    if (next) made.push({ make: next, replaces: null });
  }
  kept.sort((a, b) => a.seq - b.seq);
  // What stays (finished, in flight) keeps the run's order and numbers; the rest follows in the revision's order.
  const top = kept.reduce((max, step) => Math.max(max, step.seq), 0);
  const planned = made.map((entry) => entry.make.seq);
  const fits = planned.every((seq, index) => seq > top && (index === 0 || seq > planned[index - 1]!));
  const list: StepPlan["list"] = kept.map((step) => ({ keep: step }));
  made.forEach((entry, index) => list.push({ make: entry.make, replaces: entry.replaces, seq: fits ? entry.make.seq : top + index + 1, ...(entry.reuse ? { reuse: entry.reuse } : {}) }));
  return { list, removed, stopped };
}

/** The changes a person reads, without the unchanged rows (the journal's lines). */
export const changedLines = (changes: readonly AmendChange[]) => changes.filter((change) => change.kind !== "same" && change.kind !== "finished").map((change) => change.line);
