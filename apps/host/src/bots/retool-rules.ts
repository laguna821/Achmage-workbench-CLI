import { NEVER_CAUGHT, NOT_WRITTEN, ROLE_NOTE_PARTS, STOP_KINDS, type JournalEntry, type ProposalRevision, type ToolsChange, type ToolsItem } from "@workbench/contracts";

// 0.5.8 unit 55a (Z6, HC-19): 도구가 바뀌면 다시 묻기 — BY RULE. What a plan revision ran with (each member's engine and
// model, the installed build) is kept as its baseline; when that differs now, the steps, checks and limits are listed once
// with "무엇을 막으려고 있는가" (the plan's `why`, or the stop kind's `prevents`) and "마지막으로 걸린 때" read from the
// journal (the last time that check / review / limit actually caught something; 「한 번도 걸린 적 없음」 is a valid line).

export type ToolsSnapshot = { members: { memberId: string; role: string; provider: string; model: string | null }[]; build: string | null };

const one = (text: string, max = 120) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const ENGINE: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini" };
const engineWord = (provider: string) => ENGINE[provider] ?? provider;

/** What changed between the baseline and now, one plain line each (a member added or gone is not a tool change). */
export function toolsChanges(base: ToolsSnapshot, now: ToolsSnapshot): ToolsChange[] {
  const out: ToolsChange[] = [];
  for (const member of now.members) {
    const was = base.members.find((entry) => entry.memberId === member.memberId);
    if (!was) continue;
    if (was.provider !== member.provider) out.push({ kind: "engine", role: member.role, from: was.provider, to: member.provider, line: `「${one(member.role, 40)}」의 엔진: ${engineWord(was.provider)} → ${engineWord(member.provider)}` });
    else if ((was.model ?? null) !== (member.model ?? null)) out.push({ kind: "model", role: member.role, from: was.model, to: member.model, line: `「${one(member.role, 40)}」의 모델: ${was.model ?? "기본"} → ${member.model ?? "기본"}` });
  }
  if (base.build && now.build && base.build !== now.build) out.push({ kind: "build", role: null, from: base.build, to: now.build, line: `Workbench 판: ${base.build} → ${now.build}` });
  return out;
}

/** The key the sheet is shown once under: the plan revision and exactly this change. */
export const toolsKey = (planHash: string, changes: readonly ToolsChange[]) => `${planHash}#${changes.map((change) => `${change.kind}:${change.role ?? ""}:${change.from ?? ""}>${change.to ?? ""}`).join("|")}`;

const pad = (value: number) => String(value).padStart(2, "0");
/** 「12월 2일 15:04」 (local time). */
export const when = (at: number) => { const date = new Date(at); return `${date.getMonth() + 1}월 ${date.getDate()}일 ${pad(date.getHours())}:${pad(date.getMinutes())}`; };

/** The last entry that says this check / review / limit caught something, as a line; or NEVER_CAUGHT. */
export function lastCaught(journal: readonly JournalEntry[], match: (entry: JournalEntry) => boolean, what: (entry: JournalEntry) => string): string {
  const found = [...journal].reverse().find(match);
  return found ? `${when(found.at)} — ${one(what(found), 100)}` : NEVER_CAUGHT;
}

const memberOf = (entry: JournalEntry, role: string) => entry.who.startsWith(`${role}(`) || entry.who === role;
/** A review / verify verdict that sent the work back or left a criterion unmet. */
const caughtByReview = (role: string) => (entry: JournalEntry) => entry.title.endsWith("검토 의견") && memberOf(entry, role) && (entry.kind === "step_done" || entry.checked.includes("미충족이라고"));
/** A work step whose result a review sent back. */
const caughtWork = (role: string) => (entry: JournalEntry) => entry.title.endsWith("검토 의견") && entry.kind === "step_done" && entry.checked.includes(`「${role}」의 결과물을 보고 다시 작업 의견`);
const heldAs = (suffix: string) => (entry: JournalEntry) => entry.kind === "held" && entry.title.endsWith(suffix);

/** The steps, checks and limits of a plan revision with why and last caught (role notes' 다시 살필 절차 come after). */
export function toolsItems(revision: Pick<ProposalRevision, "steps">, journal: readonly JournalEntry[], recheck: { role: string; lines: string[] }[]): ToolsItem[] {
  const items: ToolsItem[] = [];
  for (const step of [...revision.steps].sort((a, b) => a.seq - b.seq)) {
    const check = step.kind !== "work";
    items.push({
      key: `step:${step.seq}:${step.role}`, kind: check ? "check" : "step", seq: step.seq, role: step.role, text: one(step.instruction, 200), why: step.why ? one(step.why, 200) : NOT_WRITTEN,
      lastCaught: check ? lastCaught(journal, caughtByReview(step.role), (entry) => entry.kind === "step_done" ? "다시 작업으로 돌려보냄" : "완료 기준 미충족으로 표시함")
        : lastCaught(journal, caughtWork(step.role), () => "검토가 이 단계의 결과를 다시 작업으로 돌려보냄"),
    });
  }
  const limits: [string, string, string, string][] = [
    ["limit:hold", "허락 범위 밖 요청은 멈추고 묻기", STOP_KINDS.hold.prevents, "· 허락 범위 밖"],
    ["limit:repeat", "같은 요청이 되풀이되면 멈추기", STOP_KINDS.limit_repeat.prevents, "· 같은 요청 반복"],
    ["limit:budget", "허락 범위의 한도(하루 요청 수 · 동시 실행 · 단계 수)", STOP_KINDS.limit_budget.prevents, "· 허락 범위의 한도"],
  ];
  for (const [key, text, why, suffix] of limits) items.push({ key, kind: "limit", seq: null, role: null, text, why, lastCaught: lastCaught(journal, heldAs(suffix), (entry) => entry.title) });
  for (const note of recheck) {
    note.lines.forEach((text, index) => items.push({ key: `recheck:${note.role}:${index}`, kind: "recheck", seq: null, role: note.role, text: one(text, 200), why: `역할 노트의 「${ROLE_NOTE_PARTS[1]}」`, lastCaught: "기록으로 알 수 없음(절차는 일지에 걸린 때가 남지 않습니다)" }));
  }
  return items;
}

/** The lines of a role note's 「## 다시 살필 절차」 part (none when the note is not written in two parts). */
export function recheckLines(note: string | null): string[] {
  if (!note) return [];
  const lines = note.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((entry) => new RegExp(`^#{1,4}\\s*${ROLE_NOTE_PARTS[1]}\\s*$`).test(entry.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const entry of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(entry.trim())) break;
    const text = entry.trim().replace(/^([-*+]|\d+[.)])\s+/, "");
    if (text) out.push(text);
  }
  return out.slice(0, 12);
}
