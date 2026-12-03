import type { DatabaseSync } from "node:sqlite";
import { HAND_WORDS, type WorkflowRun, type WorkflowStep } from "@workbench/contracts";
import type { RunService } from "../bots/run-service.ts";
import { oneLine } from "./cardmsg-text.ts";

// 0.5.8 unit 53a (plan § 5.10 M4): the person's hands from Telegram / Slack, through THE same gateway functions as the PC
// (bots/run-service.ts), the place written from the adapter the line came through. In a run's place (topic / thread) or as
// a reply to a step's message:
//   「내가」 + text or a file      → that step taken over, with that content as its result (B1);
//   「이렇게 고쳐서 넘겨」 + the WHOLE corrected file (an attachment) on a hand-over notice → a new revision of the hand-over (B2);
//     the same words with only free text → B4 for the step that made it (said so in the reply: no revision is made by rule
//     from an instruction);
//   「다시: <한 문장>」               → B4 for that step.
// A hand-over notice is one message per hand-over (silent), in the run's place, with the document as a file — what the
// person corrects and sends back.

/** What the messenger module calls (the run service's own functions; the place is the module's). */
export type HandsRuns = Pick<RunService, "takeOver" | "handIn" | "again" | "editHandoverWith">;

export type HandNoticeRow = { bindingId: string; stepId: string; runId: string; revision: number | null; sha256: string | null; messageId: string; chatId: string; thread: string | null; at: number };

/** Hand-over notices sent per paired chat (additions only: a new table; a 0.5.7 gateway never reads it). */
export class HandsStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS mobile_hand_notices (
        binding_id TEXT NOT NULL, step_id TEXT NOT NULL, run_id TEXT NOT NULL, revision INTEGER, sha256 TEXT NOT NULL DEFAULT '',
        message_id TEXT NOT NULL, chat_id TEXT NOT NULL, thread TEXT, at INTEGER NOT NULL,
        PRIMARY KEY (binding_id, step_id, sha256)
      );
      CREATE INDEX IF NOT EXISTS mobile_hand_notices_msg ON mobile_hand_notices(binding_id, message_id);
    `);
  }

  private row(row: Record<string, unknown>): HandNoticeRow {
    return { bindingId: String(row.binding_id), stepId: String(row.step_id), runId: String(row.run_id), revision: row.revision === null || row.revision === undefined ? null : Number(row.revision),
      sha256: String(row.sha256 ?? "") || null, messageId: String(row.message_id), chatId: String(row.chat_id), thread: row.thread === null || row.thread === undefined ? null : String(row.thread), at: Number(row.at) };
  }

  forStep(bindingId: string, stepId: string): HandNoticeRow | null {
    const row = this.db.prepare("SELECT * FROM mobile_hand_notices WHERE binding_id=? AND step_id=? ORDER BY at DESC, rowid DESC LIMIT 1").get(bindingId, stepId);
    return row ? this.row(row) : null;
  }

  has(bindingId: string, stepId: string, sha256: string | null): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM mobile_hand_notices WHERE binding_id = ? AND step_id = ? AND sha256 = ?").get(bindingId, stepId, sha256 ?? ""));
  }

  add(row: HandNoticeRow) {
    this.db.prepare("INSERT OR REPLACE INTO mobile_hand_notices (binding_id, step_id, run_id, revision, sha256, message_id, chat_id, thread, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.bindingId, row.stepId, row.runId, row.revision, row.sha256 ?? "", row.messageId, row.chatId, row.thread, row.at);
  }

  /** The newest notice of a run in this chat (Slack has no reply to one message inside a thread: the run's latest hand-over). */
  latest(bindingId: string, runId: string): HandNoticeRow | null {
    const found = this.db.prepare("SELECT * FROM mobile_hand_notices WHERE binding_id = ? AND run_id = ? ORDER BY at DESC, rowid DESC").get(bindingId, runId) as Record<string, unknown> | undefined;
    return found ? this.row(found) : null;
  }

  byMessage(bindingId: string, messageId: string): HandNoticeRow | null {
    const found = this.db.prepare("SELECT * FROM mobile_hand_notices WHERE binding_id = ? AND message_id = ? ORDER BY at DESC").get(bindingId, messageId) as Record<string, unknown> | undefined;
    return found ? this.row(found) : null;
  }
}

/** The person's words of M4, read from the start of a line (exact words; no model). */
export type HandWords = { kind: "take"; rest: string } | { kind: "correct"; rest: string } | { kind: "again"; rest: string };

export function handWords(line: string): HandWords | null {
  const text = line.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  const take = new RegExp(`^${HAND_WORDS.takeOver}(?=$|[\\s:：.,!])[\\s:：.,!]*`).exec(text);
  if (take) return { kind: "take", rest: text.slice(take[0].length).trim() };
  const correct = new RegExp(`^${HAND_WORDS.correct}(?=$|[\\s:：.,!])[\\s:：.,!]*`).exec(text);
  if (correct) return { kind: "correct", rest: text.slice(correct[0].length).trim() };
  const again = new RegExp(`^${HAND_WORDS.again}\\s*[:：]\\s*`).exec(text);
  if (again) return { kind: "again", rest: text.slice(again[0].length).trim() };
  return null;
}

const FINAL = new Set(["verified", "skipped"]);
const isReviewer = (step: WorkflowStep | undefined) => Boolean(step && (step.kind === "review" || step.kind === "verify"));

/** The step a person acts on in a run now (as run-service.ts `current`). */
export function currentStep(run: WorkflowRun): WorkflowStep | null {
  for (let index = 0; index < run.steps.length; index += 1) {
    const step = run.steps[index]!;
    if (FINAL.has(step.state)) continue;
    if (step.state === "turn_done" && step.kind === "work" && isReviewer(run.steps[index + 1])) continue;
    return step;
  }
  return null;
}

/** The step a card's message is about (run cards are ids `<kind>:<stepId>:…`). */
export function stepOfCard(run: WorkflowRun | null, cardId: string): WorkflowStep | null {
  if (!run) return null;
  const stepId = cardId.split(":")[1] ?? "";
  return run.steps.find((step) => step.id === stepId) ?? null;
}

/** The hand-overs a run has handed on (a finished step's hand-over whose next step exists), newest last. */
export function handovers(run: WorkflowRun): { step: WorkflowStep; next: WorkflowStep; path: string; revision: number | null; sha256: string | null }[] {
  const out: { step: WorkflowStep; next: WorkflowStep; path: string; revision: number | null; sha256: string | null }[] = [];
  if (run.state === "done" || run.state === "cancelled") return out;
  run.steps.forEach((step, index) => {
    if (step.state !== "turn_done" && step.state !== "verified") return;
    const output = step.outputs.find((entry) => entry.handover && entry.path);
    const next = run.steps.slice(index + 1).find((entry) => entry.state !== "skipped");
    if (output && next) out.push({ step, next, path: output.path!, revision: output.revision ?? null, sha256: output.sha256 });
  });
  return out;
}

const name = (step: WorkflowStep) => `${step.seq}단계 「${oneLine(step.role ?? "팀원")}」`;

/** The hand-over notice (first line = the notification: who hands what to whom; then how to correct it from here). */
export function handoverNoticeText(input: { run: WorkflowRun; step: WorkflowStep; next: WorkflowStep; path: string; revision: number | null; by: "member" | "person"; edited: boolean; header: string | null }): string {
  const revision = input.revision !== null ? ` ${input.revision}판` : "";
  return [
    ...(input.header ? [`「${oneLine(input.header)}」`] : []),
    `인계 문서 · ${name(input.step)} → ${name(input.next)}${revision}${input.edited ? " (사람이 고친 판)" : input.by === "person" ? " (사람이 직접 씀)" : ""}`,
    `일감 「${oneLine(input.run.title)}」 · ${oneLine(input.path)} (파일로 함께 보냅니다)`,
    "",
    `고쳐서 넘기려면: 고친 파일 전체를 이 메시지에 답장으로 보내며 「${HAND_WORDS.correct}」라고 적어 주세요. 그 파일이 인계 문서의 새 판이 되고, ${name(input.next)}가 그 판을 받습니다(이미 시작했으면 다시 할지 그대로 둘지 고르게 됩니다).`,
    `파일 없이 고칠 점만 글로 적으면(「${HAND_WORDS.correct}: …」) 새 판을 만들지 않고, 그 말을 붙여 ${name(input.step)}를 다시 합니다.`,
    `「${HAND_WORDS.again}: <한 문장>」 — 그 말을 붙여 ${name(input.step)}를 다시 합니다. 「${HAND_WORDS.takeOver}」 + 글이나 파일 — 지금 단계를 사람이 직접 한 결과로 넣습니다.`,
  ].join("\n");
}

export const HAND_HELP = `이 자리에서 손대기: 「${HAND_WORDS.takeOver}」 + 글이나 파일(지금 단계를 내 결과로), 「${HAND_WORDS.again}: <한 문장>」(그 말로 다시), 인계 문서 알림에 답장으로 고친 파일 + 「${HAND_WORDS.correct}」.`;
