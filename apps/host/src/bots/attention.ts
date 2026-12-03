import { randomUUID } from "node:crypto";
import { SAID_FIRST_KINDS, SAID_FIRST_LABEL, type SaidFirstKind, type SaidFirstToday } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import type { AttentionStore } from "./attention-store.ts";

// 먼저 꺼낸 말 — the attention number (0.5.8 52a, plan rule 14). ONE daily number the person sets (default 3) for
// everything the system says FIRST on a messenger: case notices and proposal messages (0.5.7 offers), talk invitations,
// suggestion cards, the weekly page. What is over the number is not sent: it stays only on the PC (the home list, the
// case's own notice), and an invitation simply lapses there. Nothing over the number is sent later.
//
// What it is there to prevent (rule 9): the time the system saved being filled again by the system ("시간은 AI가
// 아꼈는데, 일정은 사람이 더 촘촘히 채웠다"). What it never drops: a notice that a team waits for the person's decision
// (`waiting_decision`) — always admitted, not counted (it is not the system speaking first; the work stands still).
// Rate limits under it stay as they are (0.5.7's five case notices per expert per hour).
//
// The interface other units call is `SaidFirst` (`admit(kind, at, ref?)`). `ref` names the thing said (a case's
// notice, a proposal, a topic): asking again for the same ref answers the same — once admitted it is not counted twice
// (a retry, a second messenger), once held back it stays held back (it is not sent the next day either).

export const ATTENTION_DEFAULT = 3;
export const ATTENTION_MAX = 20;
export const ATTENTION_SETTING = "attention.daily";
/** Rows kept this long (a ref asked again after that is a new thing). */
const KEEP_MS = 60 * 86_400_000;

export interface SaidFirst {
  /** May the system say this first on a messenger now? true: say it (and it is counted); false: keep it on the PC only. */
  admit(kind: SaidFirstKind, at: number, ref?: string): boolean;
  /** Today's count for the screens ("오늘 먼저 꺼낸 말 2 / 3"). */
  today(at: number): SaidFirstToday;
}

const pad = (value: number) => String(value).padStart(2, "0");
/** The PC's local date. */
export const localDay = (at: number) => { const date = new Date(at); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; };

export const saidLine = (said: number, daily: number) => `오늘 먼저 꺼낸 말 ${said} / ${daily}`;

export type AttentionDeps = {
  store: AttentionStore;
  getMeta: (key: string) => string | null;
  setMeta: (key: string, value: string) => void;
  /** The day a moment belongs to (default: the PC's local date). Tests pass a fixed rule; they never read today's date. */
  dayOf?: (at: number) => string;
  /** The count or the number changed (the screens listen). */
  changed?: () => void;
};

export class AttentionNumber implements SaidFirst {
  private readonly deps: AttentionDeps;
  private pruned = "";

  constructor(deps: AttentionDeps) { this.deps = deps; }

  private dayOf(at: number) { return (this.deps.dayOf ?? localDay)(at); }

  /** The person's number (0 … 20; default 3). */
  daily(): number {
    const raw = Number(this.deps.getMeta(ATTENTION_SETTING));
    return this.deps.getMeta(ATTENTION_SETTING) !== null && Number.isInteger(raw) && raw >= 0 && raw <= ATTENTION_MAX ? raw : ATTENTION_DEFAULT;
  }

  setDaily(value: unknown, at: number): SaidFirstToday {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > ATTENTION_MAX) throw new HttpError(400, "attention_daily", `하루에 먼저 꺼낼 말의 수는 0부터 ${ATTENTION_MAX}까지의 정수입니다.`);
    this.deps.setMeta(ATTENTION_SETTING, String(value));
    this.deps.changed?.();
    return this.today(at);
  }

  admit(kind: SaidFirstKind, at: number, ref?: string): boolean {
    if (!SAID_FIRST_KINDS.includes(kind)) return false;
    // A team waiting for the person's decision: never dropped, never counted.
    if (kind === "waiting_decision") return true;
    const key = ref ?? randomUUID();
    const seen = this.deps.store.get(kind, key);
    if (seen) return seen.admitted;
    const day = this.dayOf(at);
    if (this.pruned !== day) { this.pruned = day; this.deps.store.prune(at - KEEP_MS); }
    const said = this.deps.store.day(day).filter((row) => row.admitted).length;
    const admitted = said < this.daily();
    this.deps.store.add({ kind, ref: key, day, admitted, at });
    this.deps.changed?.();
    return admitted;
  }

  today(at: number): SaidFirstToday {
    const day = this.dayOf(at), rows = this.deps.store.day(day), daily = this.daily();
    const byKind: Partial<Record<SaidFirstKind, number>> = {};
    for (const row of rows) if (row.admitted) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    const said = rows.filter((row) => row.admitted).length;
    return { daily, said, day, byKind, heldBack: rows.filter((row) => !row.admitted).length, line: saidLine(said, daily) };
  }

  /** In plain words, by kind (the screen's small print). */
  static kindWords(byKind: Partial<Record<SaidFirstKind, number>>): string {
    return SAID_FIRST_KINDS.filter((kind) => byKind[kind]).map((kind) => `${SAID_FIRST_LABEL[kind]} ${byKind[kind]}`).join(" · ");
  }
}
