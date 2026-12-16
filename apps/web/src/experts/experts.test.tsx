// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Case, Expert, ExpertView, Mission, MissionView, ProposalRevision, ProposalView, Session, Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { caseRowState, expertRowState, missionRowState, missionRunRowState } from "../row-state.ts";
import { PlanPanel } from "../team/PlanPanel.tsx";
import { RoleBadge } from "../team/TeamSection.tsx";
import { forgetTeamReads } from "../team/use-team.ts";
import { ExpertPage, forgetProposeProbe } from "./ExpertPage.tsx";
import { ExpertsList } from "./ExpertsList.tsx";
import { NowExperts } from "./NowExperts.tsx";
import { expertSenderLine } from "./expert-words.ts";
import { forgetExpertReads } from "./use-experts.ts";

// The expert screens over the routes (0.5.7 C4): state words from the row-state functions, the list component in both
// mounts, the page's sections (role note conflict, candidate take / drop / undo, mission pause, case actions incl. the
// feature-detected 프로젝트로), the expert plan on the creator's surface, 지금's cards, the badge and the sender line,
// and the phone's read view.

type Call = { method: string; path: string; body: unknown };
function fakeApi(route: (call: Call) => unknown, remote = false): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    isRemote: remote, calls,
    request: vi.fn(async (method: string, path: string, body?: unknown) => {
      const call = { method, path, body };
      calls.push(call);
      const answer = route(call);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  } as unknown as Api & { calls: Call[] };
}
const refuse = (status: number, code: string, message: string) => new ApiRequestError(status, { code, message });
/** Waits for an element by selector (throws until it is there, so waitFor retries). */
const element = (selector: string) => waitFor(() => { const found = document.querySelector(selector) as HTMLElement | null; if (!found) throw new Error(`${selector} not yet`); return found; });

const expert = (over: Partial<Expert> = {}): Expert => ({ id: "e1", revision: 3, slug: "mft", name: "MFT 연구 전문가", state: "active", profileId: "pr1", homeWorkId: "w-home", deskSessionId: null, skills: [], memory: { revision: 2, lineLimit: 200 }, projects: [], createdAt: 1, updatedAt: 2, retiredAt: null, ...over });
const home: Work = { id: "w-home", title: "MFT 연구 전문가", expertHome: { expertId: "e1" } } as unknown as Work;
const project: Work = { id: "w1", title: "논문 리뷰 메모", updatedAt: 5 } as unknown as Work;
const viewOf = (over: Partial<ExpertView> = {}): ExpertView => ({
  expert: expert(),
  role: { text: "# MFT 연구 전문가\n\n## 맡는 일\n- 새 문헌을 읽고 알립니다.\n", revision: 4, path: "/data/experts/mft/역할.md" },
  memory: { lines: ["2026-12-01 · 지도교수는 측정 도구의 타당도를 먼저 묻는다"], revision: 2, path: "/data/experts/mft/기억.md" },
  candidates: [{ id: "c1", expertId: "e1", text: "K-MFQ는 2019년 판을 기준으로 비교한다", evidence: [{ kind: "item", sessionId: "s-desk", itemId: "i1" }], by: { kind: "expert", expertId: "e1" }, state: "offered", at: Date.UTC(2026, 11, 1, 0, 4), decidedAt: null }],
  history: [{ id: "h1", expertId: "e1", revision: 2, kind: "add", author: "candidate", before: null, after: "2026-12-01 · 지도교수는 측정 도구의 타당도를 먼저 묻는다", at: 1 }],
  ...over,
});
const mission = (over: Partial<Mission> = {}): Mission => ({ id: "m1", expertId: "e1", revision: 1, state: "active", purpose: "새 MFT 문헌을 기존 노트와 비교한다", sources: [{ kind: "folder", path: "/home/me/새 논문" }], wakeOn: ["schedule", "asked"], scheduleIds: ["sc1"], precheck: "folder_changed", notifyWhen: { minImpact: "medium", note: "다른 주장" }, autonomy: "read_only", grantId: null, reviewAt: null, lastRunAt: 1, lastSkipAt: null, createdAt: 1, updatedAt: 1, sessionId: null, ...over });
const missionView = (over: Partial<Mission> = {}): MissionView => ({ mission: mission(over), schedules: [{ id: "sc1", sessionId: "s-m", text: "x", when: { kind: "daily", time: "09:00" }, enabled: false, nextAt: null, lastAt: null, createdAt: 1 } as never],
  runs: [{ id: "r1", missionId: "m1", expertId: "e1", wake: "asked", status: "sent", why: null, changes: [], scheduleId: null, requestId: "q", sessionId: "s-m", at: Date.UTC(2026, 11, 1, 1), nothingNew: true, casesFiled: 0 }] });
const kase = (over: Partial<Case> = {}): Case => ({ id: "k1", identity: "i", title: "새 K-MFQ 타당도 논문 2편", summary: "기존 노트와 다른 결과가 있습니다.", impact: "medium", deadline: null, sources: [{ kind: "file", ref: "/home/me/새 논문/kim2026.pdf", version: "sha256:x", readAt: 1 }],
  discoveries: [{ expertId: "e1", sessionId: "s-m", itemId: null, at: 1 }], state: "offered", workId: null, proposalId: null, snoozedUntil: null, offeredVersions: [], createdAt: 1, updatedAt: 2, closedAt: null, ...over });
const stateWith = (extra: Partial<State> = {}): State => ({ ...initialState, ready: true, works: { "w-home": home, w1: project }, sessions: { "s-desk": { id: "s-desk", workId: "w-home", purpose: "책상", status: "idle", expert: { expertId: "e1" } } as Session }, ...extra });

/** The gateway as these screens read it; `over` answers some calls differently. */
function gateway(over: (call: Call) => unknown = () => undefined, data: { view?: ExpertView; cases?: Case[]; missions?: MissionView[] } = {}) {
  const view = data.view ?? viewOf();
  return (call: Call) => {
    const special = over(call);
    if (special !== undefined) return special;
    const { method, path } = call;
    if (method === "GET" && path === "/api/experts") return { experts: [view.expert] };
    if (method === "GET" && path === "/api/experts/e1") return view;
    if (method === "GET" && path === "/api/experts/e1/missions") return { missions: (data.missions ?? [missionView()]).map((entry) => entry.mission) };
    if (method === "GET" && path.startsWith("/api/experts/e1/missions/")) return (data.missions ?? [missionView()]).find((entry) => path.endsWith(entry.mission.id)) ?? missionView();
    if (method === "GET" && path.startsWith("/api/bots/cases/k")) return { case: (data.cases ?? [kase()])[0], candidates: [] };
    if (method === "GET" && path.startsWith("/api/bots/cases")) return { cases: data.cases ?? [kase()] };
    if (method === "GET" && path === "/api/bots/proposals") return [];
    if (method === "GET" && path === "/api/agent-profiles") return { profiles: [{ id: "pr1", name: "MFT 연구 전문가", provider: "codex", model: null, effort: null, access: null, instructions: "", revision: 1, updatedAt: 1 }] };
    if (method === "GET" && path.startsWith("/api/grants")) return { grants: [] };
    if (method === "POST" && path === "/api/bots/cases/__probe__/propose") return refuse(404, "not_found", "POST /api/bots/cases/__probe__/propose");
    if (method === "POST") return view;
    return refuse(404, "not_found", path);
  };
}

beforeEach(() => { forgetExpertReads(); forgetTeamReads(); forgetProposeProbe(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("state words come from row-state.ts", () => {
  it("an expert: 퇴역 › 멈춤 › 알릴 것 있음 › 살펴보는 중 › 쉬는 중", () => {
    expect(expertRowState(expert({ state: "retired" }), { needs: 3, working: true }).word).toBe("퇴역");
    expect(expertRowState(expert({ state: "paused" }), { needs: 3, working: true }).word).toBe("멈춤");
    expect(expertRowState(expert(), { needs: 1, working: true }).word).toBe("알릴 것 있음");
    expect(expertRowState(expert(), { needs: 0, working: true }).word).toBe("살펴보는 중");
    expect(expertRowState(expert(), { needs: 0, working: false }).word).toBe("쉬는 중");
  });
  it("missions, runs (새로 알릴 것 없음 marked), cases", () => {
    expect(missionRowState("paused").word).toBe("멈춤");
    expect(missionRunRowState({ status: "sent", nothingNew: true }).word).toBe("새로 알릴 것 없음");
    expect(missionRunRowState({ status: "skipped" }).word).toBe("건너뜀");
    expect(missionRunRowState({ status: "sent", casesFiled: 2 }).word).toBe("사안 2건");
    expect(caseRowState("offered").word).toBe("새 사안");
    expect(caseRowState("snoozed").word).toBe("나중에");
  });
});

describe("the list: ONE component, two mounts", () => {
  for (const mount of ["column", "rail"] as const) {
    it(`${mount}: a row per expert with its state word and what waits (candidates + cases)`, async () => {
      const api = fakeApi(gateway());
      const onOpen = vi.fn();
      render(<ExpertsList api={api} state={stateWith()} mount={mount} currentWorkId={null} onOpen={onOpen} onOpenSession={vi.fn()} onStart={vi.fn()} />);
      const row = await screen.findByRole("treeitem", { name: /MFT 연구 전문가/ });
      expect(row.getAttribute("data-state-word")).toBe("알릴 것 있음");
      expect(within(row).getByText("2")).toBeTruthy();
      expect(document.querySelector(`[data-experts-list="${mount}"]`)).toBeTruthy();
      fireEvent.click(row);
      expect(onOpen).toHaveBeenCalledWith(home);
    });
  }
  it("+ opens the sheet: describe, six starters, roles to promote (an owned role is marked, not offered)", async () => {
    const onStart = vi.fn();
    const api = fakeApi(gateway());
    render(<ExpertsList api={api} state={stateWith()} mount="column" currentWorkId={null} onOpen={vi.fn()} onOpenSession={vi.fn()} onStart={onStart} />);
    fireEvent.click(await screen.findByRole("button", { name: "전문가 만들기" }));
    const sheet = screen.getByRole("dialog", { name: "전문가 만들기" });
    expect(within(sheet).getAllByRole("button").filter((button) => button.hasAttribute("data-starter")).map((button) => button.textContent)).toEqual(["연구", "문서 · 행정", "학술지 편집", "강의", "개발", "비서"]);
    fireEvent.click(within(sheet).getByRole("button", { name: "기존 역할을 전문가로 올리기" }));
    expect(await within(sheet).findByText("전문가 「MFT 연구 전문가」의 역할")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "연구" }));
    expect(onStart).toHaveBeenCalledWith({ starter: "research", description: undefined });
  });
});

describe("the expert's page", () => {
  const page = (api: Api, state = stateWith(), extra: Partial<Parameters<typeof ExpertPage>[0]> = {}) => render(<ExpertPage api={api} state={state} work={home} onOpenSession={vi.fn()} onOpenDocument={vi.fn()} onOpenProject={vi.fn()} {...extra} />);
  it("head: name, engine, one state word; role note, memory, mission with its wake and last run", async () => {
    page(fakeApi(gateway()));
    expect(await screen.findByRole("heading", { name: "MFT 연구 전문가", level: 1 })).toBeTruthy();
    expect(document.querySelector(".expert-page")!.getAttribute("data-state-word")).toBe("알릴 것 있음");
    expect(await screen.findByText(/Codex · 역할 노트 4판/)).toBeTruthy();
    const card = document.querySelector('[data-mission="m1"]') as HTMLElement;
    expect(within(card).getByText(/매일 09:00 \(꺼짐\)/)).toBeTruthy();
    expect(within(card).getByText("새로 알릴 것 없음")).toBeTruthy();
    expect(within(card).getByText("폴더 새 논문")).toBeTruthy();
  });
  it("role note: a revision conflict keeps the person's words and says so", async () => {
    const api = fakeApi(gateway((call) => (call.method === "PUT" && call.path === "/api/experts/e1/role" ? refuse(409, "role_changed", "역할 노트가 그사이 바뀌었습니다.") : undefined)));
    page(api);
    const role = await element('section[aria-label="역할 노트"]');
    fireEvent.click(within(role).getByRole("button", { name: "고치기" }));
    const field = screen.getByRole("textbox", { name: "역할 노트 고치기" });
    fireEvent.change(field, { target: { value: "# 새 글" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(await screen.findByText(/역할 노트가 그사이 바뀌었습니다\(밖에서 고쳤을 수 있습니다\)/)).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "역할 노트 고치기" }) as HTMLTextAreaElement).value).toBe("# 새 글");
    expect(api.calls.find((call) => call.method === "PUT")!.body).toEqual({ text: "# 새 글", expectedRevision: 4 });
  });
  it("memory candidate: take, drop (one press each) and undo the last change", async () => {
    const api = fakeApi(gateway());
    page(api);
    const candidate = await element('[data-candidate="c1"]');
    expect(within(candidate).getByRole("button", { name: "대화 「책상」" })).toBeTruthy();
    fireEvent.click(within(candidate).getByRole("button", { name: "반영" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/experts/e1/memory/candidates/c1/take")).toBe(true));
    fireEvent.click(within(candidate).getByRole("button", { name: "버림" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/experts/e1/memory/candidates/c1/drop")).toBe(true));
    fireEvent.click(document.querySelector('[data-undo="h1"]')!);
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/experts/e1/memory/changes/h1/undo")).toBe(true));
  });
  it("mission: pause sends the revision read", async () => {
    const api = fakeApi(gateway((call) => (call.method === "POST" && call.path.endsWith("/pause") ? mission({ state: "paused" }) : undefined)));
    page(api);
    const card = await element('[data-mission="m1"]');
    fireEvent.click(within(card).getByRole("button", { name: "일시 멈춤" }));
    await waitFor(() => expect(api.calls.find((call) => call.path === "/api/experts/e1/missions/m1/pause")?.body).toEqual({ expectedRevision: 1 }));
  });
  it("case: 프로젝트로 hidden while the route is absent; snooze / dismiss go to their routes", async () => {
    const api = fakeApi(gateway((call) => (call.method === "POST" && call.path.startsWith("/api/bots/cases/k1/") ? kase({ state: "snoozed" }) : undefined)));
    page(api);
    const item = await element('[data-case="k1"]');
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/cases/__probe__/propose")).toBe(true));
    expect(item.querySelector('[data-case-key="propose"]')).toBeNull();
    expect(within(item).getByText(/kim2026\.pdf/)).toBeTruthy();
    fireEvent.click(within(item).getByRole("button", { name: "나중에" }));
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/cases/k1/snooze")).toBe(true));
  });
  it("case: 프로젝트로 shown when the route exists (a made-up case is 404 case_missing, not not_found)", async () => {
    const api = fakeApi(gateway((call) => (call.path === "/api/bots/cases/__probe__/propose" ? refuse(404, "case_missing", "사안을 찾지 못했습니다.") : call.path === "/api/bots/cases/k1/propose" ? { proposal: { id: "p9" } } : undefined)));
    page(api);
    const key = await element('[data-case-key="propose"]');
    fireEvent.click(key);
    await waitFor(() => expect(api.calls.some((call) => call.path === "/api/bots/cases/k1/propose")).toBe(true));
  });
  it("retire: the confirm says what stays", async () => {
    page(fakeApi(gateway()));
    fireEvent.click(await screen.findByRole("button", { name: "퇴역" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/역할 노트, 기억, 지난 대화, 참여한 프로젝트의 기록은 그대로 남습니다/)).toBeTruthy();
  });
  it("phone: reads, take / drop and snooze / dismiss; the rest is said once to be the PC's", async () => {
    const api = fakeApi(gateway(), true);
    page(api);
    expect(await screen.findByText(/나머지는 PC에서 합니다/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "퇴역" })).toBeNull();
    expect(screen.queryByRole("button", { name: "지금 한 번 살펴보기" })).toBeNull();
    const candidate = await element('[data-candidate="c1"]');
    expect(within(candidate).getByRole("button", { name: "반영" })).toBeTruthy();
    const item = document.querySelector('[data-case="k1"]') as HTMLElement;
    expect(within(item).getByRole("button", { name: "넘기기" })).toBeTruthy();
    expect(within(item).queryByRole("button", { name: "끝남" })).toBeNull();
    expect(api.calls.some((call) => call.path.includes("__probe__"))).toBe(false);
  });
});

describe("0.6.4 E1: 참고 자료 on the expert's page", () => {
  const page = (api: Api, extra: Partial<Parameters<typeof ExpertPage>[0]> = {}) => render(<ExpertPage api={api} state={stateWith()} work={home} onOpenSession={vi.fn()} onOpenDocument={vi.fn()} onOpenProject={vi.fn()} {...extra} />);
  const withRefs = viewOf({ expert: expert({ references: [{ id: "r1", kind: "folder", path: "/home/me/학회 원고", label: "학회 원고", addedAt: 1 }] }) });

  it("shows the rows; 폴더 추가 and 파일 추가 use the pickers and post the path; a row is removed; a refusal is said", async () => {
    const api = fakeApi(gateway((call) => {
      if (call.method === "POST" && call.path === "/api/experts/e1/references" && (call.body as { path: string }).path === "/없는 곳") return refuse(400, "reference_missing", "그 자리에 파일이 없습니다. 경로를 확인해 주세요.");
      if (call.path.startsWith("/api/experts/e1/references")) return withRefs;
      return undefined;
    }, { view: withRefs }));
    const pickFolder = vi.fn(async () => "/home/me/새 자료");
    const pickFile = vi.fn(async () => "/home/me/심사 기준.pdf");
    page(api, { pickFolder, pickFile });
    const section = await screen.findByRole("region", { name: "참고 자료" });
    expect(within(section).getByText("학회 원고")).toBeTruthy();
    expect(within(section).getByText("/home/me/학회 원고")).toBeTruthy();
    fireEvent.click(within(section).getByRole("button", { name: "폴더 추가" }));
    await waitFor(() => expect(api.calls).toContainEqual({ method: "POST", path: "/api/experts/e1/references", body: { kind: "folder", path: "/home/me/새 자료" } }));
    fireEvent.click(within(section).getByRole("button", { name: "파일 추가" }));
    await waitFor(() => expect(api.calls).toContainEqual({ method: "POST", path: "/api/experts/e1/references", body: { kind: "file", path: "/home/me/심사 기준.pdf" } }));
    fireEvent.click(within(section).getByRole("button", { name: "「학회 원고」 빼기" }));
    await waitFor(() => expect(api.calls).toContainEqual({ method: "DELETE", path: "/api/experts/e1/references/r1", body: undefined }));
    pickFile.mockResolvedValueOnce("/없는 곳");
    fireEvent.click(within(section).getByRole("button", { name: "파일 추가" }));
    expect(await within(section).findByText("그 자리에 파일이 없습니다. 경로를 확인해 주세요.")).toBeTruthy();
  });

  it("without a picker (a browser on the PC) a path is typed; on the phone the block only reads", async () => {
    const api = fakeApi(gateway((call) => (call.path.startsWith("/api/experts/e1/references") ? withRefs : undefined), { view: withRefs }));
    const first = page(api);
    const section = await screen.findByRole("region", { name: "참고 자료" });
    fireEvent.change(within(section).getByRole("textbox", { name: "참고 자료 경로" }), { target: { value: "/home/me/메모.md" } });
    fireEvent.click(within(section).getByRole("button", { name: "파일 추가" }));
    await waitFor(() => expect(api.calls).toContainEqual({ method: "POST", path: "/api/experts/e1/references", body: { kind: "file", path: "/home/me/메모.md" } }));
    first.unmount();
    forgetExpertReads();
    const phone = fakeApi(gateway(() => undefined, { view: withRefs }), true);
    page(phone);
    const read = await screen.findByRole("region", { name: "참고 자료" });
    expect(within(read).getByText("학회 원고")).toBeTruthy();
    expect(within(read).queryByRole("button")).toBeNull();
  });
});

describe("0.6.4 E2: a mission's watched folders and reading sources are edited", () => {
  const page = (api: Api, extra: Partial<Parameters<typeof ExpertPage>[0]> = {}) => render(<ExpertPage api={api} state={stateWith()} work={home} onOpenSession={vi.fn()} onOpenDocument={vi.fn()} onOpenProject={vi.fn()} {...extra} />);
  const both = missionView({ sources: [{ kind: "folder", path: "/home/me/새 논문" }, { kind: "url", url: "https://example.org/cfp" }] });

  it("고치기 shows the sources; one is removed, a folder (the chooser) and a web address are added; the PATCH carries them with the rest", async () => {
    const api = fakeApi(gateway((call) => (call.method === "PATCH" ? both.mission : undefined), { missions: [both] }));
    page(api, { pickFolder: vi.fn(async () => "/home/me/심사 결과") });
    const card = await element("[data-mission=m1]");
    fireEvent.click(within(card).getByRole("button", { name: "고치기" }));
    const form = card.querySelector("form")!;
    expect(within(form).getByText("/home/me/새 논문")).toBeTruthy();
    expect(within(form).getByText("https://example.org/cfp")).toBeTruthy();
    fireEvent.click(within(form).getByRole("button", { name: "「https://example.org/cfp」 빼기" }));
    fireEvent.click(within(form).getByRole("button", { name: "지켜볼 폴더 더하기" }));
    await within(form).findByText("/home/me/심사 결과");
    fireEvent.change(within(form).getByRole("textbox", { name: "읽을 웹 주소" }), { target: { value: "https://example.org/news" } });
    fireEvent.click(within(form).getByRole("button", { name: "웹 주소 더하기" }));
    fireEvent.click(within(form).getByRole("button", { name: "저장" }));
    await waitFor(() => expect(api.calls.find((call) => call.method === "PATCH")).toMatchObject({ path: "/api/experts/e1/missions/m1", body: {
      purpose: both.mission.purpose, expectedRevision: 1,
      sources: [{ kind: "folder", path: "/home/me/새 논문" }, { kind: "folder", path: "/home/me/심사 결과" }, { kind: "url", url: "https://example.org/news" }],
    } }));
  });

  it("without a chooser a folder path is typed; the gateway's refusal is said", async () => {
    const api = fakeApi(gateway((call) => (call.method === "PATCH" ? refuse(400, "mission_folder", "그 폴더를 찾지 못했습니다: /없음") : undefined), { missions: [both] }));
    page(api);
    const card = await element("[data-mission=m1]");
    fireEvent.click(within(card).getByRole("button", { name: "고치기" }));
    const form = card.querySelector("form")!;
    fireEvent.change(within(form).getByRole("textbox", { name: "지켜볼 폴더 경로" }), { target: { value: "/없음" } });
    fireEvent.click(within(form).getByRole("button", { name: "지켜볼 폴더 더하기" }));
    fireEvent.click(within(form).getByRole("button", { name: "저장" }));
    expect(await within(card).findByText("그 폴더를 찾지 못했습니다: /없음")).toBeTruthy();
  });
});

describe("the expert plan on the creator's surface (PlanPanel)", () => {
  const revision: ProposalRevision = {
    hash: "c".repeat(64), at: 1, by: { kind: "person" }, kind: "new_expert", targetWorkId: null, title: "연구 전문가 만들기", why: "", understanding: [], goal: "새 문헌", doneCriteria: [], properties: {}, roles: [], steps: [],
    grant: { files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "none" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: [], budget: { maxConcurrent: 1, maxRunsPerDay: 10, maxSteps: 10, expiresAt: null } },
    readiness: [], openQuestions: [{ id: "weight", text: "어디에 무게를 둘까요?", recommended: "핵심 문헌 공부", choices: ["새 연구 질문 찾기", "핵심 문헌 공부"] }],
    expert: { name: "연구 전문가", keeps: "새 문헌을 따라간다", role: "# 연구 전문가\n## 맡는 일", provider: null, skills: [], missions: [{ purpose: "새 문헌 비교", wakeOn: ["schedule", "asked"], schedule: { when: { kind: "daily", time: "09:00" }, on: false } }] },
  };
  const view: ProposalView = { proposal: { id: "p1", caseId: null, creatorSessionId: "s-c", state: "interviewing", revisions: [revision], approvedHash: null, approvedAt: null, provisionId: null, createdAt: 1, updatedAt: 1, workId: null, entrance: "expert" }, plan: "## 전문가 계획", readiness: [] };
  it("shows the expert's sections and approves THIS revision's hash as 전문가 만들기", async () => {
    const api = fakeApi((call) => (call.method === "GET" ? view : call.path.endsWith("/approve") ? refuse(409, "proposal_questions", "답하지 않은 질문이 1개 있습니다.") : undefined));
    render(<PlanPanel api={api} state={stateWith()} proposalId="p1" onOpenSession={vi.fn()} onOpenDocument={vi.fn()} />);
    expect(await screen.findByRole("heading", { name: "전문가 계획" })).toBeTruthy();
    expect(screen.getByText("새 문헌 비교")).toBeTruthy();
    expect(screen.getByText(/예약\(매일 09:00\)/)).toBeTruthy();
    expect(screen.queryByText("완료 기준")).toBeNull();
    const key = screen.getByRole("button", { name: "이 판(1판)으로 전문가 만들기" });
    expect(key.getAttribute("data-hash")).toBe("c".repeat(64));
    fireEvent.click(key);
    await waitFor(() => expect(document.body.textContent).toContain("답하지 않은 질문이 1개 있습니다"));
    expect(screen.getByRole("button", { name: "그대로 진행" })).toBeTruthy();
  });
});

describe("지금 and the badges", () => {
  it("0.5.8: the cases and memory candidates are cards of the one list now — none of the 0.5.7 case cards or memory lines here", async () => {
    const api = fakeApi(gateway());
    const view = render(<NowExperts api={api} state={stateWith()} />);
    await waitFor(() => expect(api.calls.some((call) => call.path.startsWith("/api/experts"))).toBe(true));
    expect(screen.queryByText("새 K-MFQ 타당도 논문 2편")).toBeNull();
    expect(screen.queryByRole("button", { name: "「MFT 연구 전문가」 기억 후보 1개" })).toBeNull();
    view.unmount();
  });
  it("an expert's conversation carries the badge; the sender line names the expert and the mission", () => {
    render(<RoleBadge session={{ id: "s", expert: { expertId: "e1", missionId: "m1" } } as Session} />);
    expect(screen.getByText("전문가")).toBeTruthy();
    expect(expertSenderLine({ kind: "expert", expertId: "e1", missionId: "m1" }, "MFT 연구 전문가")).toBe("「MFT 연구 전문가」 전문가가 보냄 · 상시 임무");
    expect(expertSenderLine({ kind: "expert", expertId: "e1" }, "MFT 연구 전문가")).toBe("「MFT 연구 전문가」 전문가가 보냄");
    expect(expertSenderLine({ kind: "schedule", scheduleId: "x" }, null)).toBeNull();
  });
});
