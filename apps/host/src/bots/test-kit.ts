import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateSessionRequest, ProjectNote, Provider, Session, TranscriptItem, Work, WorkbenchEvent } from "@workbench/contracts";
import { Store } from "../store.ts";
import type { ReadinessFacts } from "./readiness.ts";
import { BotService } from "./service.ts";

// A BotService over a real state database and stand-ins for the session manager (tests of bots/*).

export const AT = Date.UTC(2026, 11, 1, 5, 0, 0);
const dirs: string[] = [];
export function cleanBotKits() { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); }

export const work = (id: string, title: string, over: Partial<Work> = {}) => ({ id, title, cwd: `/projects/${id}`, archivedAt: null, folderId: null, updatedAt: AT, ...over }) as unknown as Work;
export const session = (id: string, workId: string, over: Partial<Session> = {}) => ({
  id, workId, provider: "claude", nativeSessionId: null, archivedAt: null, purpose: `대화 ${id}`, status: "idle", preview: null, updatedAt: AT, createdAt: AT, queued: [], lastError: null, ...over,
}) as unknown as Session;

export const NOTE: ProjectNote = {
  path: "/projects/w-hnmr/HNMR 재도전.md", exists: true, properties: [], stage: null, tags: [],
  decisions: [{ line: 10, text: "이번에는 요청서 준비까지만 한다", done: false }, { line: 11, text: "업체 회신은 메일로만 받는다", done: false }],
  questions: [{ line: 14, text: "첨부 PDF를 누가 확인하나", done: false }],
  body: "", free: "# HNMR 재도전 준비\n\n목표: HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.\n", problem: null, revision: 3, lastAuthor: "user", lastSessionId: null, artifactId: "art-note",
};

export type FactsOver = Partial<Omit<ReadinessFacts, "folder">>;
export const facts = (over: FactsOver = {}) => (folder: string | null): ReadinessFacts => ({
  engine: () => ({ installed: true, loggedIn: true }),
  refuses: () => null,
  skills: async () => [{ name: "paper-curation", dir: "/home/person/.claude/skills/paper-curation", enabled: true, shadowed: false, problem: null }],
  geminiHomeSkill: () => false,
  home: "/home/person",
  writable: () => true,
  room: () => ({ pressure: false, running: 0, limit: 4 }),
  ...over,
  folder,
});

export function botKit(options: { facts?: FactsOver; send?: (sessionId: string, requestId: string, text: string, engineText: string) => Promise<unknown>; items?: readonly TranscriptItem[]; provider?: Provider } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "wb-bots-"));
  dirs.push(dir);
  const store = new Store(join(dir, "state.sqlite"));
  const works = new Map<string, Work>([["w-hnmr", work("w-hnmr", "HNMR 재도전 준비")], ["w-home", work("w-home", "텔레그램 대화", { messengerHome: { kind: "telegram", registered: true } } as Partial<Work>)], ["w-old", work("w-old", "보관한 프로젝트", { archivedAt: AT })]]);
  const sessions = new Map<string, Session>([["s-done", session("s-done", "w-hnmr", { purpose: "요청표 고치기" })], ["s-busy", session("s-busy", "w-hnmr", { status: "running" })]]);
  const events: WorkbenchEvent[] = [];
  const sent: { sessionId: string; requestId: string; text: string; engineText: string }[] = [];
  let made = 0;
  let clock = AT;
  const service = new BotService({
    store: store.bots,
    publish: (event) => { events.push(event); },
    sessions: () => sessions,
    works: () => works,
    createSession: (workId: string, request: CreateSessionRequest, activate: boolean) => {
      const created = session(`s-new-${++made}`, workId, { provider: request.provider, purpose: request.purpose ?? "대화" });
      sessions.set(created.id, created);
      if (activate) works.set(workId, { ...works.get(workId)!, activeSessionId: created.id });
      return created;
    },
    markCreator: (sessionId, proposalId) => { const marked = { ...sessions.get(sessionId)!, creator: { proposalId } }; sessions.set(sessionId, marked); return marked; },
    send: async (sessionId, requestId, text, engineText) => { sent.push({ sessionId, requestId, text, engineText }); return options.send?.(sessionId, requestId, text, engineText); },
    note: (target) => (target.id === "w-hnmr" ? NOTE : null),
    documents: (workId) => (workId === "w-hnmr" ? [{ name: "요청표.xlsx" }, { name: "업체 회신.pdf" }] : []),
    items: () => options.items ?? [],
    skills: async () => [{ name: "paper-curation", description: "논문을 찾아 정리합니다" }],
    facts: facts(options.facts),
    defaultProvider: () => options.provider ?? "claude",
    scrub: (text) => text,
    document: (id) => (id === "art-req" ? "요청표" : null),
    now: () => (clock += 1000),
  });
  return { service, store, works, sessions, events, sent };
}

/** A whole, valid draft as a creator would hand it in. */
export function draftJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: "HNMR 수정 요청서 준비 팀",
    why: "업체 회신이 와서 요청표를 다시 맞춰야 합니다.",
    understanding: [
      { text: "목표는 HNMR 측정 재신청에 필요한 수정 요청서를 완성하는 것입니다.", basis: "record", evidence: [{ kind: "document", artifactId: "art-req", revision: 3 }] },
      { text: "결정한 것을 다시 찾는 데 시간이 듭니다.", basis: "interpretation", evidence: [] },
      { text: "첨부 PDF를 누가 확인할지는 아직 모릅니다.", basis: "unknown", evidence: [] },
    ],
    goal: "HNMR 측정 재신청에 필요한 수정 요청서를 완성한다.",
    doneCriteria: ["요청표의 모든 항목에 근거가 붙어 있다", "사람이 검토 단계를 확인했다"],
    roles: [
      { name: "자료 점검", provider: "claude", duty: "업체 회신과 요청표를 대조합니다", reads: "업체 회신.pdf, 요청표", skills: ["paper-curation"], leaves: "대조표 한 장", when: "팀을 만든 직후", humanDecides: "빠진 항목을 넣을지", linksTo: "검토에게 대조표를 넘깁니다" },
      { name: "검토", provider: "codex", duty: "대조표가 맞는지 다른 눈으로 봅니다", reads: "대조표", skills: [], leaves: "검토 의견", when: "대조표가 나온 뒤", humanDecides: "의견을 받아들일지", linksTo: "자료 점검에게 고칠 점을 돌려줍니다" },
    ],
    steps: [
      { seq: 1, role: "자료 점검", kind: "work", instruction: "최신 회신 PDF 한 건으로 요청표 3개 항목을 대조합니다", handsOver: ["대조표"] },
      { seq: 2, role: "검토", kind: "review", instruction: "대조표의 근거를 확인합니다", handsOver: ["검토 의견"] },
    ],
    openQuestions: [{ id: "end", text: "이번 목표는 요청서 준비까지인가요, 업체의 수정 완료 확인까지인가요?", recommended: "요청서 준비까지", choices: ["요청서 준비까지", "수정 완료 확인까지"] }],
    ...over,
  };
}
