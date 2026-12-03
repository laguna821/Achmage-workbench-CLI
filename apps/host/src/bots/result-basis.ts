import {
  BASIS_HEADING, BASIS_LABEL, basisCountLine, basisShapeOf,
  type BasisClaim, type BasisCounts, type BasisKind, type BasisShape, type PlanUse, type StepBasis, type WorkflowRun, type WorkflowStep,
} from "@workbench/contracts";

// 근거는 쓰임만큼 (0.5.8 53c, plan § 5 A2 scaled by Z4; rule 5). A hand-over document (`workbench-team done --handover`)
// carries its basis, as much as the run's 쓰임 asks — checked by RULE when the member hands it in:
//   되풀이 · 남에게 넘김  the fixed shape: a `## 근거` section, one line per claim — 기록에서 확인 (with what was read:
//                       documents and their revisions) / 해석 / 아직 모름;
//   한 번 쓰고 끝         only the counts line 「근거: 확인 3 · 해석 2 · 아직 모름 1」 (or the section, counted) — asked, never
//                       refused when missing (nothing is recorded then), unless an 아직 모름 it received would vanish.
// An 아직 모름 the step received can never be dropped or reworded (e.g. into "문제없음"): the next hand-over must carry the
// same line again — still 아직 모름, or 기록에서 확인 with what was read. A run without a 쓰임 (0.5.7) is not asked.

const WORDS: [BasisKind, string][] = [["record", BASIS_LABEL.record], ["interpretation", BASIS_LABEL.interpretation], ["unknown", BASIS_LABEL.unknown]];
const ITEM = /^\s*[-*+]\s*\[?\s*(기록에서 확인|해석|아직 모름)\s*\]?\s*[:：]?\s*(.*)$/;
const READ = /(?:\s+[—–-]{1,2}\s*|\s*[(（]\s*)읽은 것\s*[:：]\s*(.+?)\s*[)）]?\s*$/;
const COUNTS = /근거\s*[:：]\s*확인\s*(\d+)\s*[·・,]\s*해석\s*(\d+)\s*[·・,]\s*아직 모름\s*(\d+)/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const NO_PROBLEM = /문제\s*없|이상\s*없|괜찮/;

export const BASIS_LIMITS = { claims: 60, claim: 400, read: 10 } as const;

/** A claim's text for comparing (NFC, spaces folded, closing punctuation dropped). */
export const claimKey = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().replace(/[.。!?…]+$/, "").toLowerCase();

/** The `## 근거` section's claims (null: no such section) and a counts line, if any. */
export function readBasis(text: string): { claims: BasisClaim[] | null; counts: BasisCounts | null } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let claims: BasisClaim[] | null = null;
  let level = 0;
  let inside = false;
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const heading = HEADING.exec(line);
    if (heading) {
      if (inside && heading[1]!.length <= level) inside = false;
      if (!inside && heading[2]!.replace(/[:：]$/, "").trim() === BASIS_HEADING) { inside = true; level = heading[1]!.length; claims ??= []; }
      continue;
    }
    if (!inside) continue;
    const item = ITEM.exec(line);
    if (!item) continue;
    const kind = WORDS.find(([, word]) => word === item[1])![0];
    let body = item[2]!.trim();
    let read: string[] = [];
    const found = READ.exec(body);
    if (found) {
      read = found[1]!.split(/\s*[,，、;]\s*/).map((entry) => entry.trim()).filter(Boolean).slice(0, BASIS_LIMITS.read);
      body = body.slice(0, found.index).trim();
    }
    if (body) claims!.push({ kind, text: body.slice(0, BASIS_LIMITS.claim), read });
  }
  const line = COUNTS.exec(text);
  const counts = line ? { record: Number(line[1]), interpretation: Number(line[2]), unknown: Number(line[3]) } : null;
  return { claims, counts };
}

export const countOf = (claims: readonly BasisClaim[]): BasisCounts => ({
  record: claims.filter((claim) => claim.kind === "record").length,
  interpretation: claims.filter((claim) => claim.kind === "interpretation").length,
  unknown: claims.filter((claim) => claim.kind === "unknown").length,
});

/** What the member is told to write, by the run's 쓰임 (the step request; the refusal repeats it). */
export function basisInstruction(use: PlanUse | null | undefined): string[] {
  const shape = basisShapeOf(use);
  if (!shape) return [];
  if (shape === "counts") return [
    "근거(이 일감은 한 번 쓰고 끝): 인계 문서에 한 줄 「근거: 확인 N · 해석 N · 아직 모름 N」을 적으세요(기록에서 확인한 주장 · 해석한 주장 · 아직 모르는 것의 수).",
  ];
  return [
    `근거(이 일감은 ${use === "handed" ? "남에게 넘김" : "되풀이"}): 인계 문서에 「## ${BASIS_HEADING}」 절을 두고 주장마다 한 줄로 적으세요.`,
    `  - ${BASIS_LABEL.record}: <주장> — 읽은 것: <문서 이름> <n>판, <파일 경로>   (읽은 것이 없으면 확인이 아닙니다)`,
    `  - ${BASIS_LABEL.interpretation}: <주장> — 읽은 것: <…>`,
    `  - ${BASIS_LABEL.unknown}: <아직 모르는 것>`,
    `  넘겨받은 인계 문서의 「${BASIS_LABEL.unknown}」은 그대로 옮겨 적으세요. 빼거나 "문제없음"으로 바꾸지 않습니다. 확인했으면 같은 문장을 「${BASIS_LABEL.record}」로 옮기고 읽은 것을 적으세요.`,
  ];
}

/** The 아직 모름 lines the step received: the basis of the hand-over it reads (the step before it that handed one over). */
export function upstreamUnknowns(run: WorkflowRun, step: WorkflowStep): string[] {
  const before = run.steps.filter((entry) => entry.seq < step.seq && entry.state !== "skipped" && entry.outputs.some((out) => out.handover));
  const previous = before.at(-1);
  return (previous?.basis?.claims ?? []).filter((claim) => claim.kind === "unknown").map((claim) => claim.text);
}

export type BasisCheck = { ok: true; basis: StepBasis } | { ok: false; line: string };

/** The hand-over's basis checked by the run's 쓰임; `upstream`: the 아직 모름 lines it received. */
export function checkBasis(text: string, use: PlanUse | null | undefined, upstream: readonly string[] = []): BasisCheck | null {
  const shape: BasisShape | null = basisShapeOf(use);
  if (!shape) return null;
  const { claims, counts } = readBasis(text);
  const refuse = (problems: string[]) => ({ ok: false as const, line: [`인계 문서의 근거를 받지 않았습니다.`, ...problems.map((entry) => `- ${entry}`), ...basisInstruction(use)].join("\n") });
  if (claims && claims.length > BASIS_LIMITS.claims) return refuse([`근거의 주장은 ${BASIS_LIMITS.claims}줄까지입니다.`]);
  if (shape === "counts") {
    const found = claims && claims.length ? countOf(claims) : counts;
    // 한 번 쓰고 끝 asks the least (Z4): without the counts line nothing is refused and nothing is recorded — unless the step
    // received an 아직 모름, which can never be dropped.
    if (!found && !upstream.length) return null;
    if (!found) return refuse([`넘겨받은 인계 문서의 「${BASIS_LABEL.unknown}」 ${upstream.length}개를 적어야 합니다: 「근거: 확인 N · 해석 N · 아직 모름 N」 한 줄이나 「## ${BASIS_HEADING}」 절.`]);
    if (found.unknown < upstream.length) return refuse([`넘겨받은 인계 문서의 「${BASIS_LABEL.unknown}」이 ${upstream.length}개인데 ${found.unknown}개만 적혀 있습니다. 확인한 것이면 「## ${BASIS_HEADING}」 절에 읽은 것과 함께 적으세요.`]);
    return { ok: true, basis: { shape, counts: found, claims: claims ?? [] } };
  }
  if (!claims) return refuse([`「## ${BASIS_HEADING}」 절이 없습니다.`]);
  if (!claims.length) return refuse([`「## ${BASIS_HEADING}」 절에 주장이 한 줄도 없습니다.`]);
  const problems: string[] = [];
  for (const claim of claims) if (claim.kind === "record" && !claim.read.length) problems.push(`「${claim.text.slice(0, 80)}」: ${BASIS_LABEL.record}에는 읽은 것(문서와 판, 파일)이 있어야 합니다.`);
  const byKey = new Map(claims.map((claim) => [claimKey(claim.text), claim]));
  for (const unknown of upstream) {
    const carried = byKey.get(claimKey(unknown));
    if (!carried) { problems.push(`넘겨받은 「${BASIS_LABEL.unknown}: ${unknown.slice(0, 120)}」이 빠졌습니다. 같은 문장으로 옮겨 적으세요.`); continue; }
    if (carried.kind === "interpretation") problems.push(`「${unknown.slice(0, 80)}」은 넘겨받을 때 ${BASIS_LABEL.unknown}이었습니다. 해석으로 바꾸지 말고, 확인했으면 ${BASIS_LABEL.record}(읽은 것과 함께), 아니면 ${BASIS_LABEL.unknown}으로 두세요.`);
  }
  // "아직 모름" never turns into "문제없음": a line that says so without anything read is refused.
  for (const claim of claims) if (claim.kind !== "unknown" && !claim.read.length && NO_PROBLEM.test(claim.text)) problems.push(`「${claim.text.slice(0, 80)}」: 읽은 것 없이 문제없다고 적을 수 없습니다. 모르면 ${BASIS_LABEL.unknown}으로 두세요.`);
  if (problems.length) return refuse(problems);
  return { ok: true, basis: { shape, counts: countOf(claims), claims } };
}

/** The journal's / card's counts line for a step basis. */
export const basisLine = (basis: StepBasis | null | undefined) => (basis ? `근거: ${basisCountLine(basis.counts)}` : null);
