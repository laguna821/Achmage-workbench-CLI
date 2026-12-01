import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Expert, Mission, MissionRun, Session, TranscriptItem, WorkbenchEvent } from "@workbench/contracts";
import { EventBus } from "../bus.ts";
import { SessionManager } from "../sessions.ts";
import { Store } from "../store.ts";
import { emptyStatus, type ProviderAdapter } from "../providers/types.ts";
import { CaseService } from "./case-service.ts";
import { caseDeps } from "./case-wire.ts";
import { ExpertService } from "./experts.ts";

// Cases over the gateway's real records (tests of bots/case-*): a real state database, session manager and expert
// service; missions are written straight into their table (their own unit makes them); a run's request is the user
// item a mission's run carries (actor `expert` with its mission), with its run row; the clock is the test's.

export const T0 = Date.UTC(2026, 11, 1, 5, 0, 0);
const cleanups: (() => Promise<void> | void)[] = [];
export async function cleanCaseKits() { for (const close of cleanups.splice(0).reverse()) await close(); }

export function caseKit() {
  const dir = mkdtempSync(join(tmpdir(), "wb-cases-")), store = new Store(join(dir, "state.sqlite")), bus = new EventBus();
  const manager = new SessionManager(store, bus, { hostId: "host", hostLabel: "시험", dataDir: dir, managedWorksDir: join(dir, "works") });
  const adapter: ProviderAdapter = { provider: "codex", init: async () => {}, status: () => emptyStatus("codex"), refreshStatus: async () => emptyStatus("codex"), login: async () => ({ url: null, message: "" }),
    send: async () => {}, interrupt: async () => {}, answerApproval: async () => false, shutdown: async () => {}, steer: async () => false };
  manager.registerAdapter(adapter);
  const experts = new ExpertService({ manager, store: store.experts, dataDir: dir, bus });
  experts.attach();
  const events: WorkbenchEvent[] = [];
  bus.subscribe((event) => { events.push(event); });
  const clock = { now: T0 };
  const secret = join(dir, "secret");
  mkdirSync(secret, { recursive: true });
  const cases = new CaseService(caseDeps({ store: store.bots.cases, manager, experts, missions: store.missions, bus, scrub: (text) => text.replaceAll("sk-SECRET", "[숨김]"),
    placeProblem: (path) => (path.startsWith(`${secret}/`) || path === secret ? "이 파일은 근거로 쓸 수 없습니다(열쇠 보관 폴더)" : null), now: () => clock.now }));
  cleanups.push(async () => { cases.stop(); await manager.shutdown(); store.close(); rmSync(dir, { recursive: true, force: true }); });

  let made = 0;
  const expert = (name: string): Expert => experts.create({ name, provider: "codex", model: null, effort: null, role: "" }).expert;
  /** A mission written into its table (watching `folder`), minimum impact `minImpact`. */
  const mission = (owner: Expert, over: Partial<Mission> & { folder?: string } = {}): Mission => {
    const { folder, ...rest } = over;
    const entry: Mission = {
      id: `m-${++made}`, expertId: owner.id, revision: 1, state: "active", purpose: "메일과 연구 자료를 살핍니다", sources: folder ? [{ kind: "folder", path: folder }] : [], wakeOn: ["schedule", "asked"], scheduleIds: [],
      precheck: "none", notifyWhen: { minImpact: "medium", note: "" }, autonomy: "read_only", grantId: null, reviewAt: null, lastRunAt: null, lastSkipAt: null, createdAt: T0, updatedAt: T0, projects: [], sessionId: null, ...rest,
    };
    store.missions.put(entry);
    return entry;
  };
  /** A conversation in the expert's place, and (with a mission) a run's request in it with its run row. */
  const conversation = (owner: Expert, run?: Mission | null): Session => {
    const session = manager.createSession(owner.homeWorkId, { provider: "codex", purpose: run ? "임무" : "책상" }, false);
    if (run) request(session, run);
    return session;
  };
  /** A new run's request in a mission conversation (a user item with the expert actor and its run row). */
  const request = (session: Session, run: Mission): string => {
    const requestId = `req-${++made}`;
    manager.sink.upsertItem(session.id, { kind: "user", id: `user:${requestId}`, text: "[상시 임무 · Workbench가 보낸 요청]", at: clock.now, actor: { kind: "expert", expertId: run.expertId, missionId: run.id } } as TranscriptItem);
    const row: MissionRun = { id: `run-${requestId}`, missionId: run.id, expertId: run.expertId, wake: "schedule", status: "sent", why: null, changes: [], scheduleId: null, requestId, sessionId: session.id, at: clock.now, casesFiled: 0 };
    store.missions.addRun(row);
    return requestId;
  };
  const items = (sessionId: string) => manager.items(sessionId).items;
  const notices = (sessionId: string) => items(sessionId).filter((item): item is Extract<TranscriptItem, { kind: "notice" }> => item.kind === "notice" && item.id.startsWith("case:"));
  /** Open attention items (the notifications take items in a microtask: wait for it). */
  const openAttention = async () => { await new Promise((done) => setTimeout(done, 0)); return manager.snapshot().attention!.events.filter((event) => event.kind === "input_needed" && event.resolvedAt === null); };
  return { dir, store, bus, manager, experts, cases, events, clock, secret, expert, mission, conversation, request, items, notices, openAttention };
}

export type CaseKit = ReturnType<typeof caseKit>;

/** A filing as an engine would hand it in. */
export const filing = (over: Record<string, unknown> = {}) => ({ matterKey: "hnmr-재신청-2차", title: "HNMR 수정 요청 건", summary: "업체가 요청표 3번을 고쳤다고 회신했습니다.", impact: "high", sources: [], ...over });
