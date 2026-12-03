import type { ApprovalGrant, Case, ChannelKind, MemoryCandidate, MessengerCommand, PermissionRequest, ProposalRevision } from "@workbench/contracts";
import { CardService, type CardCases, type CardGrants, type CardMemory, type CardProposals } from "../bots/card-service.ts";
import type { AuditRow } from "../bots/card-suggest.ts";
import { newDir } from "../bots/provision-kit.ts";
import { runRig, startedRun, type RunRig } from "../bots/run-kit.ts";
import { OutwardService } from "../bots/outward-service.ts";
import { join as joinPath } from "node:path";
import { deniedPath, homeDenyRoots } from "../bots/policy-rules.ts";
import { MobileCards } from "./cardmsg.ts";
import { amendParts } from "../bots/amend-kit.ts";
import { ChannelCore } from "./core.ts";
import { FakeAdapter } from "./fake-adapter.ts";
import { ChannelLog } from "./log.ts";
import { Redactor } from "./redact.ts";
import type { Binding } from "./store.ts";

// Tests of the mobile command (0.5.8 unit 51c): a real gateway's run records (bots/run-kit.ts), THE card service, the real
// channel core with in-memory Telegram and Slack (fake-adapter.ts) and the mobile module joined to it. The kinds that are
// not a run's (a plan, a case, memory, widen / withdraw) come from stand-ins of the providers the card service is handed
// in the gateway; each records what it was asked so the PC and the messenger can be compared call for call.

export const MARK = "SCRUBME";
export const scrub = (text: string) => text.split(MARK).join("[가림]");
const DAY = 86_400_000;

export type Calls = string[];

/** The providers of the non-run card kinds, recording every call (what a decision changed). */
export function standIns(now: () => number, calls: Calls, over: { plan?: Partial<ProposalRevision>; planText?: string } = {}) {
  const revision: ProposalRevision = {
    hash: "h".repeat(64), at: now() - 1000, by: { kind: "person" }, kind: "new_project", targetWorkId: null, title: "HNMR 재도전 팀", why: "재도전", understanding: [], goal: "요청서를 완성한다", doneCriteria: ["대조됨"], properties: {},
    roles: [{ name: "자료 점검", provider: "claude", duty: "", reads: "", skills: [], leaves: "", when: "", humanDecides: "", linksTo: "" }],
    steps: [{ seq: 1, role: "자료 점검", kind: "work", instruction: "대조", handsOver: [] }],
    grant: { files: { write: "project", read: "project" }, commands: { allow: ["make report"] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } },
    readiness: [], openQuestions: [], ...over.plan,
  };
  const state = { proposal: "interviewing" as string, snoozed: 0 };
  const proposals: CardProposals = {
    open: () => (state.proposal === "interviewing" ? [{ id: "p1", workId: null, snoozedUntil: state.snoozed || null, state: state.proposal }] : []),
    current: () => ({ revision, number: 2 }),
    view: async () => ({ plan: over.planText ?? `# 작전지도\n\n## 목표\n요청서를 완성한다 ${MARK}\n\n## 단계\n1. 대조 — 자료 점검`, readiness: [] }) as never,
    approve: async (id, hash, proceed) => { calls.push(`approve:${id}:${hash.slice(0, 4)}:${proceed}`); state.proposal = "approved"; return "만들기 시작"; },
    // 51g: 「이대로 받기」 of a no-team answer (the gateway hands `acceptNoTeam`).
    accept: (id, hash, proceed) => { calls.push(`accept:${id}:${hash.slice(0, 4)}:${proceed}`); state.proposal = "approved"; return "프로젝트 노트에 남겼습니다"; },
    snooze: (id) => { calls.push(`snooze:${id}`); state.snoozed = now() + DAY; },
    decline: (id) => { calls.push(`decline:${id}`); state.proposal = "declined"; },
  };
  const entry: Case = { id: "k1", identity: "i", title: `학회 마감 변경 ${MARK}`, summary: "마감이 12월 20일로 바뀌었습니다", impact: "high", deadline: now() + DAY, sources: [{ kind: "url", ref: "https://example.org/cfp", version: "v2", readAt: now() }],
    discoveries: [{ expertId: "e1", sessionId: "x", itemId: null, at: now() }], state: "open", workId: null, proposalId: null, snoozedUntil: null, offeredVersions: [], createdAt: now() - 500, updatedAt: now() - 500, closedAt: null, filings: 1 };
  const cases: CardCases = {
    open: () => (entry.state === "open" && !(entry.snoozedUntil && entry.snoozedUntil > now()) ? [entry] : []),
    expertName: () => "학술 비서",
    snooze: (id, until) => { calls.push(`case-snooze:${id}:${until - now()}`); entry.snoozedUntil = until; },
    dismiss: (id) => { calls.push(`case-dismiss:${id}`); entry.state = "dismissed"; },
    propose: async (id) => { calls.push(`case-propose:${id}`); entry.proposalId = "p9"; return "크리에이터가 작전지도를 씁니다."; },
  };
  const candidates: MemoryCandidate[] = [1, 2].map((n) => ({ id: `c${n}`, expertId: "e1", text: `배운 줄 ${n}`, evidence: [], by: { kind: "person" }, state: "offered", at: now() - 400 + n, decidedAt: null }));
  const memory: CardMemory = {
    waiting: () => [{ expertId: "e1", name: "학술 비서", candidates }],
    takeAll: (id) => { calls.push(`take-all:${id}`); for (const c of candidates) c.state = "taken"; },
    drop: (id, candidate) => { calls.push(`drop:${id}:${candidate}`); const c = candidates.find((x) => x.id === candidate); if (c) c.state = "dropped"; },
  };
  const request: PermissionRequest = { kind: "command", targets: ["make report --from 회신.pdf"], title: "make", detail: null, cwd: "/p/HNMR", tool: "Bash" };
  const grant = { id: "g1", revision: 1, state: "active", subject: { teamId: "t" }, workId: "w-grant", approvedRevisionHash: "x", createdAt: now() - 40 * DAY, updatedAt: now() - 40 * DAY, ...revision.grant } as unknown as ApprovalGrant;
  const rows: AuditRow[] = [];
  for (let n = 0; n < 5; n += 1) {
    const at = now() - (n + 1) * 3_600_000;
    rows.push({ id: n * 2 + 1, at, sessionId: "s1", actor: null, request, decision: "hold", rule: "outside:command", grantId: "g1", requestId: `r${n}` });
    rows.push({ id: n * 2 + 2, at: at + 1, sessionId: "s1", actor: null, request: { ...request, tool: "hold:once" }, decision: "allow", rule: "person:once", grantId: "g1", requestId: `r${n}` });
  }
  const grants: CardGrants = {
    list: () => [grant],
    revisions: () => [{ revision: 1, draft: revision.grant, at: now() - 40 * DAY }],
    auditSince: () => rows,
    additionFor: () => ({ ok: true }),
    addFromRecord: (id, _session, req, place) => { calls.push(`widen:${id}:${req.targets[0]}:${place}`); return { added: true, why: null }; },
    withdrawLine: (id, field, entryText, place) => { calls.push(`withdraw:${id}:${field}:${entryText}:${place}`); return null; },
  };
  return { proposals, cases, memory, grants };
}

export type MobileKit = Awaited<ReturnType<typeof mobileKit>>;
const kits: { stop: () => Promise<void> }[] = [];
export async function cleanMobileKits() { for (const kit of kits.splice(0).reverse()) await kit.stop(); }

/**
 * One gateway: runs (real records), THE card service, the channel core with both messengers and the mobile module.
 * `providers`: also the stand-ins for the non-run card kinds.
 */
export async function mobileKit(options: { providers?: boolean; /** 51g: the stand-in plan's revision fields. */ plan?: Partial<ProposalRevision>; /** 51g: 「질문을 바꾼다」 as the gateway hands it. */ reframe?: (runId: string, stepId: string, place: import("@workbench/contracts").CardPlace) => Promise<string>; levels?: Partial<Record<ChannelKind, MessengerCommand>>; topics?: boolean; slackScopes?: string[] | null; budget?: boolean; dir?: string; saidFirst?: { admit(kind: "suggestion" | "waiting_decision", at: number, ref?: string): boolean }; /** 0.5.8 53a (M4): the run service's hands joined. */ hands?: boolean;
  /** 0.5.8 54c: more run-service options (a document registry, kept files) and the screen link of card messages. */ run?: Partial<import("../bots/run-service.ts").RunOptions>; screenUrl?: () => string | null;
  teams?: import("./cardmsg.ts").MobileCardsOptions["teams"];
  /** 0.5.8 55b (HC-25): a line in a project's place. */ request?: (workId: string, line: string, place: import("@workbench/contracts").CardPlace) => import("@workbench/contracts").RequestStarted } = {}) {
  const clock = { now: new Date(2026, 11, 2, 10, 0).getTime() };
  const t: RunRig = runRig(options.dir ?? newDir(), { clock, ...(options.run ? { run: options.run } : {}) });
  const calls: Calls = [];
  const interrupted: string[] = [];
  const answers: string[] = [];
  t.runs.hooks.answerHold = (_id, choice) => { answers.push(choice); return "request"; };
  const stand = options.providers ? standIns(() => clock.now, calls, options.plan ? { plan: options.plan } : {}) : null;
  /** Every request of a held turn, as the broker would hand them to the card service (by the run's hold id). */
  const held = new Map<string, PermissionRequest[]>();
  // 0.5.8 53b: members' drafts (no draft exists unless a test makes one).
  const outward = new OutwardService({
    store: t.store.outward, runs: t.runs, works: () => t.manager.view.works, sessions: () => t.manager.view.sessions, team: (id) => t.store.bots.provisions.team(id),
    scrub, filesDir: joinPath(t.dir, "outward-files"), now: () => clock.now,
    // review F1: the stored secret (MARK) for the attachments' scan; the fixed deny list with the project as "home"
    // (so a project's .ssh / .aws is a denied place) plus the project's engine-config places (.git, .claude …).
    stored: () => [MARK],
    denied: (real, project) => { const fixed = { roots: homeDenyRoots(project), home: project, gatewayPorts: [], needles: [] }; const hit = deniedPath(real, "read", fixed, project) ?? deniedPath(real, "write", fixed, project); return hit?.reason ?? null; }, changed: (draft) => t.bus.publish({ type: "bots.changed", proposalId: null, workId: draft.workId, runId: draft.runId, cards: true }),
  });
  const cards = new CardService({
    store: t.store.cards, runs: t.runs, team: (id) => t.store.bots.provisions.team(id), works: () => t.manager.view.works, scrub, publish: (event) => t.bus.publish(event), now: () => clock.now,
    outward,
    ...(stand ? { proposals: stand.proposals, cases: stand.cases, memory: stand.memory, grants: stand.grants } : {}),
    heldRequests: (holdId) => held.get(holdId) ?? null,
    ...(options.reframe ? { reframe: options.reframe } : {}),
  });
  // 0.5.8 55a: the amend unit's cards (the amended plan's approval, the in-flight choice, 「더 짧게」) over the same records.
  const amend = amendParts(t, { scrub, clock });
  cards.amend = amend.amend;
  const log = new ChannelLog(new Redactor(), () => undefined, () => clock.now);
  const core = new ChannelCore({ store: t.store, manager: t.manager, bus: t.bus, log, now: () => clock.now, retryMs: [1, 1], footer: false });
  const telegram = new FakeAdapter("telegram", "7000000001");
  const slack = new FakeAdapter("slack", "B0SLACK01");
  telegram.topicsAllowed = options.topics ?? true;
  slack.held = options.slackScopes === undefined ? null : options.slackScopes;
  core.attach(telegram);
  core.attach(slack);
  const levels: Record<ChannelKind, MessengerCommand> = { telegram: "all", slack: "all", ...options.levels };
  const mobile = new MobileCards({
    cards, store: t.store.channels.mobile, bindings: () => t.store.channels.bindings(), level: (kind) => levels[kind],
    runs: () => t.runs.runs(), works: () => t.manager.view.works, subscribe: (listener) => t.bus.subscribe(listener),
    dataDir: t.dir, now: () => clock.now, boardGapMs: 0, tickMs: 0, retire: (bindingId, messageId, at) => t.store.channels.retireMessage(bindingId, messageId, at),
    interrupt: async (sessionId) => { interrupted.push(sessionId); return true; }, expertDesk: (expertId) => (expertId === "e1" ? "desk-e1" : null), expertOfSession: (sessionId) => (sessionId === "desk-e1" ? "e1" : null), expertName: () => "학술 비서", ...(options.saidFirst ? { saidFirst: options.saidFirst } : {}),
    ...(options.hands ? { hands: t.runs, handStore: t.store.channels.hands } : {}),
    questions: {
      current: (id) => {
        const plan = t.store.bots.current(id)?.revision;
        return plan ? { hash: plan.hash, questions: plan.openQuestions.filter((q) => !q.answer) } : null;
      },
      answer: (id, questionId, text, hash, place) => { amend.service.answer(id, { questionId, answer: text, hash }, place); },
    },
    ...(options.teams ? { teams: options.teams } : {}),
    ...(options.request ? { request: options.request } : {}),
    ...(options.screenUrl ? { screenUrl: options.screenUrl } : {}),
  });
  core.use(mobile);
  await core.start();
  mobile.start();
  const settle = async () => {
    for (let round = 0; round < 6; round += 1) {
      await t.settle();
      await core.idle();
      await mobile.idle();
    }
  };
  const pair = async (adapter: FakeAdapter, userId = adapter.kind === "slack" ? "U0HONG" : "555"): Promise<Binding> => {
    const { code } = core.beginPairing(adapter.kind, adapter.botId);
    await adapter.deliver(adapter.message(`/start ${code}`, { userId }));
    const request = core.pairing(adapter.kind, adapter.botId).request!;
    const binding = await core.approvePairing(adapter.kind, adapter.botId, request.id);
    await settle();
    return binding;
  };
  const stop = async () => { mobile.close(); await core.close(); await t.stopAll(); };
  core.commandLevel = (kind) => levels[kind];
  const handle = { t, clock, cards, outward, amend, core, telegram, slack, mobile, levels, calls, answers, stand, settle, pair, stop, interrupted, held, startedRun: (over: Record<string, unknown> = {}) => startedRun(t, over) };
  kits.push(handle);
  return handle;
}

/** A press of the button with this label as the person sees it now, from the paired person (or `userId`). */
export async function press(kit: MobileKit, adapter: FakeAdapter, label: string, options: { userId?: string; chatId?: string; cardId?: string } = {}) {
  const userId = options.userId ?? (adapter.kind === "slack" ? "U0HONG" : "555");
  const chatId = options.chatId ?? userId;
  // On the card's own message when named (two cards may both offer 「그대로 두기」).
  const row = options.cardId ? kit.t.store.channels.mobile.openCards(kit.t.store.channels.bindings().find((binding) => binding.kind === adapter.kind && !binding.revokedAt)!.id).find((entry) => entry.cardId === options.cardId) : null;
  const onMessage = row ? adapter.shown(row.messageId)?.buttons?.flat().find((button) => button.label === label) : null;
  const found = onMessage && row ? { token: onMessage.token, messageId: row.messageId } : adapter.buttonOf(label, chatId);
  await adapter.deliver(adapter.press(found.token, { userId, messageId: found.messageId, chat: { kind: adapter.kind, botId: adapter.botId, chatId, chatType: chatId.startsWith("C") ? "group" : "dm" } }));
  await kit.settle();
  return found;
}
