import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelKind, Session, WorkbenchEvent } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { ChannelCore } from "../channels/core.ts";
import { FakeAdapter } from "../channels/fake-adapter.ts";
import { ChannelLog } from "../channels/log.ts";
import { Redactor } from "../channels/redact.ts";
import type { Binding } from "../channels/store.ts";
import { StandInEngine } from "../channels/test-kit.ts";
import { Pkm } from "../pkm.ts";
import { Projects } from "../project.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { attachCases } from "./case-wire.ts";
import { ExpertService } from "./experts.ts";
import { gatewayBots } from "./gateway.ts";
import { attachOffers } from "./offer-wire.ts";
import { draftJson } from "./test-kit.ts";

// One gateway over a temporary folder for the tests of bots/offer-*: the real state database, session manager, project
// notes, experts, proposals, provisioning, runs and cases; the real channel core with in-memory messengers (Telegram and
// Slack fakes) and the stand-in engines of the channel tests. `restart()` opens a new gateway on the same files (the
// gateway object killed: nothing in memory survives). No model, no process, no network.

export const AT = Date.UTC(2026, 11, 2, 1, 0, 0);
const dirs: string[] = [];
const live: { stop: () => Promise<void> }[] = [];
export async function cleanOfferKits() {
  for (const kit of live.splice(0).reverse()) await kit.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export type OfferKitOptions = { fault?: string; slack?: boolean };

export function openOfferKit(dir: string, clock: { now: number }, options: OfferKitOptions = {}) {
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  const store = new Store(join(dataDir, "state.sqlite"));
  const bus = new EventBus();
  const events: WorkbenchEvent[] = [];
  bus.subscribe((event) => { events.push(event); });
  const manager = new SessionManager(store, bus, { hostId: "h", hostLabel: "노트북", managedWorksDir: join(dataDir, "works"), dataDir });
  const claude = new StandInEngine(() => manager.sink, "claude");
  const codex = new StandInEngine(() => manager.sink, "codex");
  manager.registerAdapter(claude);
  manager.registerAdapter(codex);
  const pkm = new Pkm(store, bus, manager, { dataDir, vaultDebounceMs: 30 });
  const projects = new Projects(store, bus, manager, pkm);
  const experts = new ExpertService({ manager, store: store.experts, dataDir, bus, now: () => clock.now });
  experts.attach(pkm);
  const scrub = (text: string) => text.replaceAll("sk-SECRET", "[숨김]");
  const bots = gatewayBots({ dataDir, store, bus, manager, projects, scrub, hide: () => undefined, home: join(dir, "home"),
    ...(options.fault ? { provisionFault: options.fault } : {}),
    expertOf: (id) => { try { const found = experts.get(id); return { name: found.name, state: found.state }; } catch { return null; } } });
  const caseWire = attachCases({ bots, store: store.bots.cases, manager, experts, missions: store.missions, bus, scrub, tickMs: 3_600_000, now: () => clock.now });
  const log = new ChannelLog(new Redactor(), () => undefined, () => clock.now);
  const core = new ChannelCore({ store, manager, bus, log, now: () => clock.now, retryMs: [1, 1], projects: () => projects, dataDir, footer: false });
  const telegram = new FakeAdapter("telegram", "7000000001");
  core.attach(telegram);
  const slack = options.slack ? new FakeAdapter("slack", "B0SLACK01") : null;
  if (slack) core.attach(slack);
  const wire = attachOffers({ bots, store, manager, experts, projects, bus, scrub, channel: { addExtension: (extension) => core.use(extension) }, home: join(dir, "home"), tickMs: 3_600_000, now: () => clock.now });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    wire.close();
    caseWire.close();
    await core.close();
    bots.provisions.close();
    bots.runs.close();
    pkm.close();
    await new Promise((done) => setTimeout(done, 10));
    await manager.shutdown();
    store.close();
  };
  const handle = { dir, dataDir, store, bus, events, manager, claude, codex, pkm, projects, experts, bots, cases: caseWire.cases, core, telegram, slack, offers: wire.offers, lessons: wire.lessons, clock, options, stop };
  live.push(handle);
  return handle;
}

export type OfferKit = ReturnType<typeof openOfferKit>;

export async function offerKit(options: OfferKitOptions = {}): Promise<OfferKit> {
  const dir = mkdtempSync(join(tmpdir(), "wb-offers-"));
  dirs.push(dir);
  const kit = openOfferKit(dir, { now: AT }, options);
  await kit.core.start();
  return kit;
}

/** The gateway object dies and a new one opens on the same files; what main.ts does at start runs again. */
export async function restartOfferKit(kit: OfferKit, options: OfferKitOptions = {}): Promise<OfferKit> {
  await kit.stop();
  const again = openOfferKit(kit.dir, kit.clock, options);
  await again.core.start();
  await again.bots.provisions.resumeAll();
  await again.bots.runs.resumeAll();
  await settleOffers(again);
  return again;
}

/** Everything set in motion settled (the core's background, the module's chain, the bus's microtasks). */
export async function settleOffers(kit: Pick<OfferKit, "core" | "offers">) {
  for (let round = 0; round < 6; round += 1) {
    await new Promise((done) => setTimeout(done, 2));
    await kit.core.idle();
    await kit.offers.idle();
  }
}

/** Pair a phone on one messenger the way a person does. */
export async function pairOn(kit: OfferKit, adapter: FakeAdapter, userId = "555"): Promise<Binding> {
  const { code } = kit.core.beginPairing(adapter.kind as ChannelKind, adapter.botId);
  await adapter.deliver(adapter.message(`/start ${code}`, { userId }));
  const request = kit.core.pairing(adapter.kind as ChannelKind, adapter.botId).request;
  if (!request) throw new Error("the phone's request did not reach the PC");
  const binding = await kit.core.approvePairing(adapter.kind as ChannelKind, adapter.botId, request.id);
  await settleOffers(kit);
  return binding;
}

/** A press of the button with this label on the newest message that shows it (or a given message). */
export async function pressOn(kit: OfferKit, adapter: FakeAdapter, label: string, options: { userId?: string; messageId?: string; token?: string } = {}) {
  const found = options.token ? { token: options.token, messageId: options.messageId! } : adapter.buttonOf(label, options.userId ?? "555");
  await adapter.deliver(adapter.press(found.token, { ...(options.userId ? { userId: options.userId } : {}), messageId: options.messageId ?? found.messageId }));
  await settleOffers(kit);
  return found;
}

/** An expert, a desk conversation of it, and a case it filed (a message source; impact high: it is offered at once). */
export function expertWithCase(kit: OfferKit, over: Record<string, unknown> = {}) {
  const view = kit.experts.create({ name: "학술지 운영 담당", provider: "claude", model: null, effort: null, role: "학술지 투고 메일을 살피고 할 일을 찾습니다." });
  const desk = kit.experts.desk(view.expert.id);
  const answer = kit.cases.file(desk.id, { matterKey: "hnmr-재신청-2차", title: "HNMR 수정 요청 건", summary: "업체가 요청표 3번을 고쳤다고 회신했습니다.", impact: "high", deadline: "2026-12-20", sources: [{ kind: "message", ref: "mail-hnmr-1" }], ...over });
  const entry = kit.cases.list(true).at(-1)!;
  return { expert: view.expert, desk, answer, entry };
}

/** The creator's revision through the real `workbench-bot propose` path (as the stand-in creator would hand it in). */
export async function creatorProposes(kit: OfferKit, creatorSessionId: string, over: Record<string, unknown> = {}) {
  const answer = await kit.bots.service.propose(creatorSessionId, JSON.stringify(readyDraft(over)));
  if (answer.code !== 0) throw new Error(answer.stderr);
  await settleOffers(kit);
  return answer;
}

/** A plan that is ready on this kit (no skills to find; no open question unless given). */
export function readyDraft(over: Record<string, unknown> = {}) {
  const base = draftJson({ kind: "new_project", openQuestions: [], properties: { 분류: ["연구"] } });
  const roles = (base.roles as Record<string, unknown>[]).map((role) => ({ ...role, skills: [] }));
  return { ...base, roles, grant: { files: { write: "project", read: "project" }, commands: { allow: ["npm test", "pandoc"] }, network: { fetch: "read" }, tools: ["workbench-peers"], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude", "codex"], budget: { maxConcurrent: 1, maxRunsPerDay: 12, maxSteps: 10, expiresAt: null } }, ...over };
}

export const sessionsIn = (kit: OfferKit, workId: string): Session[] => [...kit.manager.view.sessions.values()].filter((session) => session.workId === workId);
