import { LEDGER_KIND_LABEL, SHORTEN_ITEMS_MAX, type LedgerPlanFacts, type ShortenItem, type WorkflowRun } from "@workbench/contracts";

// 0.5.8 unit 55a (Z5, HC-21): 「다음에는 더 짧게」 picked BY RULE from the ledger's queries over the runs of the same plan
// (ledger-count.ts `planFacts`: steps never touched in the last N runs, steps that only fix the form of the step before,
// cards of the same kind and target answered the same way every time). No model; nothing changes until the person picks
// and approves the creator's new revision. An item answered 그대로 is not suggested again for that plan revision.

const one = (text: string, max = 80) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };

/** Whether an ended run is one 「더 짧게」 looks at: its 쓰임 is 되풀이, or the same plan ran before. */
export function shortenApplies(run: Pick<WorkflowRun, "use" | "state">, sameRuns: number): boolean {
  return run.state === "done" && (run.use === "repeated" || sameRuns >= 2);
}

/** The items, by rule, in a fixed order (form-only steps, untouched steps, same answers), without those kept as 그대로. */
export function shortenItems(facts: LedgerPlanFacts, kept: ReadonlySet<string>): ShortenItem[] {
  const items: ShortenItem[] = [];
  const add = (item: ShortenItem) => { if (!kept.has(item.key) && !items.some((entry) => entry.key === item.key)) items.push(item); };
  for (const step of facts.formatOnly) {
    add({ key: `format:${step.key}`, source: "format_only", seq: step.seq, role: step.role, what: `${step.seq}단계 「${one(step.role, 40)}」 — ${one(step.instruction)}`,
      record: `앞 단계(「${one(step.previous, 60)}」)의 꼴만 고치는 단계입니다(왜 있는가: ${one(step.why, 80)})` });
  }
  // 「지난 N번 모두」 needs N ≥ 2: one run is not a pattern.
  if (facts.lastRuns >= 2) {
    for (const step of facts.untouched) {
      add({ key: `untouched:${step.key}`, source: "untouched", seq: step.seq, role: step.role, what: `${step.seq}단계 「${one(step.role, 40)}」 — ${one(step.instruction)}`,
        record: `지난 ${step.runs}번 모두 손대지 않고 지나감` });
    }
  }
  for (const same of facts.sameAnswer) {
    const label = LEDGER_KIND_LABEL[same.kind as keyof typeof LEDGER_KIND_LABEL] ?? same.kind;
    add({ key: `same:${same.step?.key ?? "-"}:${same.kind}:${one(same.target, 120)}`, source: "same_answer", seq: same.step?.seq ?? null, role: same.step?.role ?? null,
      what: `${same.step ? `${same.step.seq}단계 · ` : ""}${label} 「${one(same.target, 60)}」`, record: `지난 ${same.times}번 모두 「${one(same.answer, 40)}」로 답함` });
  }
  return items.slice(0, SHORTEN_ITEMS_MAX);
}

/** The lines the 「더 짧게」 creator gets: each chosen item with its record and the person's choice. */
export function shortenLines(items: readonly ShortenItem[]): string[] {
  const word = { remove: "빼기", merge: "합치기", tool: "도구 · 스킬로 바꾸기", keep: "그대로" } as const;
  return items.filter((item) => item.answer && item.answer !== "keep").map((item) => `${item.what}: ${word[item.answer!]} — 기록: ${item.record}`);
}
