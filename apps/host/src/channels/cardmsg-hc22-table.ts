import { browserSessionName } from "@workbench/contracts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STOP_KINDS, type PermissionRequest, type PersonCard, type StopKind } from "@workbench/contracts";
import { MARK, type MobileKit } from "./cardmsg-kit.ts";
import { AMEND_SETUPS } from "../bots/amend-kit.ts";

// HC-22's generator (0.5.8 unit 51c), shared by the messenger test (cardmsg-hc22.test.ts) and the phone screen's
// (devices/phone-hc22.test.ts, 54c): how each stop kind is brought about on a fresh gateway, what a decision can change,
// and the table of every stop kind × every choice of the registry.

export const REQUEST: PermissionRequest = { kind: "command", targets: [`make report --from 회신.pdf --token ${MARK}`], title: "make", detail: null, cwd: "/p/HNMR", tool: "Bash" };

/** How each stop kind is brought about on a fresh gateway (runs: the real run service; others: the providers' stand-ins). */
export const SETUPS: Record<StopKind, (k: MobileKit) => Promise<void>> = {
  hold: async (k) => {
    const { member } = await k.startedRun();
    const worker = member("자료 점검");
    await k.t.runs.held(worker, `${worker}|req-1`, REQUEST, { decision: "hold", grantId: "g1", rule: "outside:command", message: "허락 범위에 없는 요청입니다" });
    await k.t.end(worker, k.t.sent[0]!.commandId);
  },
  question: async (k) => {
    const { member } = await k.startedRun();
    const worker = member("자료 점검");
    await k.t.runs.ask(worker, { question: "빠진 항목 3번을 요청서에 넣을까요?", choices: ["넣기", "빼기"] });
    await k.t.end(worker, k.t.sent[0]!.commandId);
  },
  limit_repeat: async (k) => {
    const { member } = await k.startedRun();
    const worker = member("자료 점검");
    for (let round = 0; round < 4; round += 1) {
      await k.t.runs.wait(worker, { for: "회신", until: null, key: "k", folder: null });
      await k.t.end(worker, k.t.sent.at(-1)!.commandId);
      await k.t.runs.hubDelivered("k", "같은 회신");
      await k.t.settle();
    }
  },
  limit_budget: async (k) => {
    k.t.provisions.hooks.createGrant = () => "g-budget";
    k.t.runs.hooks.budgetRefusal = () => "오늘 팀원에게 보낼 수 있는 요청 수(5번)를 다 썼습니다.";
    await k.startedRun();
    k.t.runs.hooks.budgetRefusal = undefined;
  },
  needs_check: async (k) => { k.t.mode.next = "lost"; await k.startedRun(); k.t.mode.next = "turn"; },
  step_failed: async (k) => {
    const { member } = await k.startedRun();
    await k.t.end(member("자료 점검"), k.t.sent[0]!.commandId, "failed");
  },
  run_end: async (k) => {
    const { member, cwd } = await k.startedRun({ steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }] });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "대조표.md"), "x");
    await k.t.runs.done(member("자료 점검"), { summary: "끝", outputs: ["대조표.md"], handover: null });
    await k.t.end(member("자료 점검"), k.t.sent[0]!.commandId);
  },
  // 0.5.8 53b: a member's draft (its open phase; the follow-up phase is channels/outward-hc22.test.ts).
  outward: async (k) => {
    const { member, cwd } = await k.startedRun();
    const worker = member("자료 점검");
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(cwd, "견적.md"), "견적 요청 품목 3개");
    await k.outward.draft(worker, JSON.stringify({ kind: "메일", to: ["vendor@example.org"], subject: "견적 요청", body: "안녕하세요.\n견적을 부탁드립니다.", attachments: ["견적.md"] }));
    await k.t.end(worker, k.t.sent[0]!.commandId);
  },
  // 0.5.8 55a: the amended plan's approval, the in-flight choice, 「더 짧게」 (bots/amend-kit.ts).
  amend_approval: (k) => AMEND_SETUPS.amend_approval(k),
  amend_inflight: (k) => AMEND_SETUPS.amend_inflight(k),
  shorten_suggestion: (k) => AMEND_SETUPS.shorten_suggestion(k),
  plan_approval: async () => undefined,
  case: async () => undefined,
  memory: async () => undefined,
  widen_suggestion: async () => undefined,
  withdraw_suggestion: async () => undefined,
};
export const PROVIDED = new Set<StopKind>(["plan_approval", "case", "memory", "widen_suggestion", "withdraw_suggestion"]);

/** Everything a decision can change, without ids (two gateways never share them) and without the place of the journal. */
export async function state(k: MobileKit) {
  const runs = k.t.runs.runs().map((run) => ({
    state: run.state, paused: Boolean(run.paused), endedBy: (run as { endedBy?: string }).endedBy ?? null,
    steps: run.steps.map((step) => [step.seq, step.state, step.attempt, step.waiting?.kind ?? null, (step.waiting as { budget?: unknown } | null)?.budget ? "budget" : null]),
    journal: k.t.store.bots.runs.journal(run.workId).filter((entry) => entry.kind === "decided").map((entry) => (entry.decision ?? "").replace(/ · (PC|텔레그램|Slack|휴대폰)에서 정함$/, "")),
  }));
  const list = await k.cards.list();
  return {
    runs,
    sent: k.t.sent.map(entry => entry.text
      .replace(`-s=${browserSessionName(entry.sessionId)}`, "-s=<this worker>")
      .replace(/[0-9a-f-]{36}/g, "<id>")),
    answers: [...k.answers],
    calls: k.calls.map((call) => call.replace(/:(PC|텔레그램|Slack|휴대폰)$/, "")), open: list.cards.map((card) => card.kind).sort(),
  };
}

export const TEXT_ANSWER = "3번은 빼고 4번을 넣어 주세요";
export async function cardOf(k: MobileKit, kind: StopKind): Promise<PersonCard> {
  const card = (await k.cards.list()).cards.find((entry) => entry.kind === kind);
  if (!card) throw new Error(`no ${kind} card`);
  return card;
}

/** The table: every stop kind × every choice its card offers in the setup (read from a probe gateway). */
export const TABLE: [StopKind, string][] = [];
for (const kind of Object.keys(SETUPS) as StopKind[]) {
  for (const choice of STOP_KINDS[kind].choices) TABLE.push([kind, choice.id]);
}

