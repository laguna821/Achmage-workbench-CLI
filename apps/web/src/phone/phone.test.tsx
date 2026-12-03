// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_CHANGED, HAND_LABEL, PHONE_WORDS, STOP_KINDS, type CardsList, type DevicePermission, type PersonCard, type RunView, type StepHands, type WorkflowStep } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import { initialState, type State } from "../state.ts";
import { CardView } from "../cards/PersonCard.tsx";
import { NowCards } from "../cards/NowCards.tsx";
import { forgetCardReads } from "../cards/use-cards.ts";
import { RunHands } from "../team/StepHands.tsx";
import { TeamSection } from "../team/TeamSection.tsx";
import { forgetTeamReads } from "../team/use-team.ts";
import { cardLinkOf, forgetCardLink, takeCardLink } from "./card-link.ts";
import { commandOf } from "./phone-command.ts";
import { canShareFiles, PhoneOutwardSend } from "./PhoneOutwardSend.tsx";
import { SCREEN_LINK_HINT, ScreenLinkSetting } from "./ScreenLinkSetting.tsx";

// 0.5.8 unit 54c — the phone screen: the level from what the person allowed the device, the same cards (HC-26 on screen),
// the hands with the phone's own hand-over editor, the draft's keys (what the phone can really do), 「화면에서 열기」.

vi.mock("../components/docs/MarkdownEditor.tsx", () => ({
  MarkdownEditor: ({ value, onChange }: { value: string; onChange: (text: string) => void }) => <textarea aria-label="인계 문서 글" value={value} onChange={(event) => onChange(event.target.value)} />,
}));

type Call = { method: string; path: string; body: unknown };
function phoneApi(permissions: DevicePermission[] | null, route: (call: Call) => unknown = () => ({})): Api & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    isRemote: permissions !== null, calls,
    devicePermissions: async () => permissions,
    request: vi.fn(async (method: string, path: string, body?: unknown) => { const call = { method, path, body }; calls.push(call); const answer = route(call); if (answer instanceof Error) throw answer; return answer; }),
    raw: vi.fn(async () => new TextEncoder().encode("견적 요청 품목 3개").buffer),
    artifactText: vi.fn(async () => ({ text: "대조표 — 팀원이 쓴 1판", revision: 1 })),
  } as unknown as Api & { calls: Call[] };
}
const state: State = { ...initialState, ready: true, sessions: {} };

function card(kind: PersonCard["kind"], extra: Partial<PersonCard> = {}): PersonCard {
  return {
    id: `${kind}:s1:1`, kind, headline: "1단계 「자료 점검」가 허락 범위 밖의 명령 실행을 하려다 멈췄습니다: make deploy", revision: "r".repeat(64),
    subject: { workId: "w1", work: "HNMR", runId: "r1", run: "요청서", stepId: "s1", step: "1단계 「자료 점검」", member: "자료 점검" },
    judgement: STOP_KINDS[kind].judgement, prevents: STOP_KINDS[kind].prevents, done: "끝난 것", stopped: "멈춘 것", kept: "지켜지는 것", systemInitiated: false,
    basis: { request: { kind: "command", text: "make deploy", tool: "Bash", cwd: null }, places: [], rule: "허락 범위 밖", documents: [], counts: [], lines: [] },
    choices: STOP_KINDS[kind].choices.map((choice) => ({ ...choice, effect: `${choice.label}의 효과` })), createdAt: 1, folder: null, ...extra,
  } as PersonCard;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); forgetCardReads(true); forgetTeamReads(); forgetCardLink(); });

describe("the level is what the person allowed the device", () => {
  it("전부 / 읽기와 세우기만 / 읽기만, and the PC decides everything", () => {
    expect(commandOf(null).phone).toBe(false);
    expect(commandOf(["read", "approve"])).toMatchObject({ phone: true, level: "all" });
    const stop = commandOf(["read", "cancel"]);
    expect(stop.level).toBe("read_stop");
    expect(stop.may("choice", "deny")).toBe(true);
    expect(stop.may("choice", "once")).toBe(false);
    expect(stop.may("halt")).toBe(true);
    expect(stop.may("decide")).toBe(false);
    expect(commandOf(["read"]).may("choice", "deny")).toBe(false);
  });

  it("a card on a 읽기와 세우기만 phone: 거절 is a key; 이번만 허용 and 범위에 추가 say where to decide; the basis starts folded", async () => {
    const api = phoneApi(["read", "cancel"]);
    render(<CardView api={api} card={card("hold")} onReload={vi.fn()} />);
    await waitFor(() => expect((screen.getByRole("button", { name: "거절" }) as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole("button", { name: "이번만 허용" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "범위에 추가" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(PHONE_WORDS.notAtThisLevel)).toHaveLength(2);
    expect((document.querySelector(".person-card-basis") as HTMLDetailsElement).open).toBe(false);
    // Every choice's effect is written (never only in a title): a thumb has no hover.
    for (const label of ["이번만 허용", "범위에 추가", "거절"]) expect(screen.getByText(`${label}의 효과`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "거절" }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    // The body names the choice and the revision shown — never a place.
    expect(api.calls[0]).toEqual({ method: "POST", path: `/api/bots/cards/${encodeURIComponent("hold:s1:1")}/decide`, body: { choiceId: "deny", revision: "r".repeat(64) } });
  });
});

describe("HC-26 on screen: the phone's 지금 is the PC's list", () => {
  it("the same cards in the same order, with the same choices", async () => {
    const list: CardsList = { cards: [card("hold"), card("question", { id: "question:s2:1" }), card("step_failed", { id: "failed:s3:1" })], passages: [], at: 1 };
    const shown = async (api: Api) => {
      localStorage.clear();
      render(<NowCards api={api} state={state} onOpenSession={vi.fn()} />);
      await waitFor(() => expect(document.querySelectorAll(".person-card").length).toBe(3));
      const ids = Array.from(document.querySelectorAll<HTMLElement>(".person-card")).map((element) => [element.dataset.card, Array.from(element.querySelectorAll(".person-card-choice")).map((entry) => (entry as HTMLElement).dataset.choice)]);
      cleanup(); forgetCardReads(true);
      return ids;
    };
    const pc = await shown(phoneApi(null, () => list));
    const phone = await shown(phoneApi(["read", "approve"], () => list));
    expect(phone).toEqual(pc);
  });
});

const step = (seq: number, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({ id: `s${seq}`, runId: "r1", seq, memberId: `m${seq}`, kind: "work", instruction: "대조", handsOver: ["대조표"], state: "verified", attempt: 1, commandId: null, sessionId: `c${seq}`,
  waiting: null, outputs: [], summary: null, verdict: null, startedAt: 1, endedAt: null, role: seq === 1 ? "자료 점검" : "초안", ...extra }) as WorkflowStep;
const hands = (stepId: string, actions: StepHands["actions"]): StepHands => ({ stepId, actions, handover: null, attempts: [], stale: null, by: "member" });
const runView = (steps: WorkflowStep[], list: StepHands[]): RunView => ({ run: { id: "r1", workId: "w1", teamId: "t1", proposalId: null, title: "요청서", goal: "", doneCriteria: [], state: "running", steps, createdAt: 1, updatedAt: 1, endedAt: null }, journal: [], members: [], current: null, actions: [], hands: list }) as RunView;

describe("the hands on the phone", () => {
  it("인계 문서 고치기 opens the phone's Markdown sheet; 고친 판을 넘기기 sends the whole text bound to the revision shown; a moved one says 바뀌었습니다", async () => {
    let stale = true;
    const api = phoneApi(["read", "approve"], (call) => {
      if (call.method === "GET") return { runId: "r1", stepId: "s1", seq: 1, role: "자료 점검", path: "인계/1-자료 점검.md", artifactId: "doc-1", revision: 1, current: 1, sha256: null, by: "member", next: { stepId: "s2", seq: 2, role: "초안", started: false } };
      if (stale) { stale = false; return new ApiRequestError(409, { code: "card_changed", message: CARD_CHANGED }); }
      return runView([step(1)], []);
    });
    render(<RunHands api={api} view={runView([step(1), step(2, { state: "pending", startedAt: null })], [hands("s1", ["edit_handover"])])} onOpenDocument={vi.fn()} onActed={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: HAND_LABEL.edit_handover }));
    const editor = await screen.findByLabelText("인계 문서 글");
    expect((editor as HTMLTextAreaElement).value).toBe("대조표 — 팀원이 쓴 1판");
    const send = screen.getByRole("button", { name: PHONE_WORDS.handoverSend }) as HTMLButtonElement;
    expect(send.disabled).toBe(true); // nothing changed yet
    fireEvent.change(editor, { target: { value: "대조표 — 휴대폰에서 2항을 고침" } });
    fireEvent.click(send);
    await screen.findByText(/바뀌었습니다/);
    expect(api.calls.at(-1)).toEqual({ method: "POST", path: "/api/bots/runs/r1/steps/s1/handover-text", body: { text: "대조표 — 휴대폰에서 2항을 고침", shown: 1 } });
    fireEvent.click(send);
    await screen.findByText(/넘겼습니다: 2단계 「초안」가 고친 판을 받습니다/);
  });

  it("a phone that may not act sees no hand keys (not a key that would only be refused)", async () => {
    const api = phoneApi(["read", "cancel"]);
    const { container } = render(<RunHands api={api} view={runView([step(1)], [hands("s1", ["again", "edit_handover"])])} onOpenDocument={vi.fn()} onActed={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelectorAll("[data-hand]")).toHaveLength(0);
  });
});

describe("the team on the phone", () => {
  it("no 「PC에서 봅니다」, no 팀 꾸리기; the members and the run", async () => {
    const api = phoneApi(["read", "approve"], (call) => {
      if (call.path.startsWith("/api/bots/teams")) return [{ id: "t1", workId: "w1", proposalId: "p1", state: "active", members: [{ id: "m1", name: "자료 점검", state: "active", sessionId: null, provider: "claude" }], grantId: null, createdAt: 1, updatedAt: 1 }];
      if (call.path.startsWith("/api/bots/runs?")) return [{ id: "r1", teamId: "t1", createdAt: 1 }];
      if (call.path === "/api/bots/runs/r1") return { ...runView([step(1, { state: "running" })], []), members: [{ memberId: "m1", state: "running", stepId: "s1" }] };
      if (call.path.startsWith("/api/bots/proposals")) return [];
      if (call.path.startsWith("/api/grants")) return { grants: [] };
      return {};
    });
    const work = { id: "w1", title: "HNMR" } as never;
    render(<TeamSection api={api} state={state} work={work} folded={false} onFold={vi.fn()} visibleSessionId={null} onOpenSession={vi.fn()} onStart={vi.fn()} onKey={vi.fn()} />);
    await screen.findByText("자료 점검");
    expect(screen.queryByText(/PC에서 봅니다/)).toBeNull();
    expect(screen.queryByLabelText("팀 꾸리기 (작전지도부터)")).toBeNull();
  });
});

describe("a draft handed over, on the phone (what the phone can do — detected, never pretended)", () => {
  const handed = (files: NonNullable<PersonCard["outward"]>["files"]) => ({ kind: "outward" as const, subject: { workId: "w1", work: "HNMR" },
    outward: { draftId: "d1", revision: 2, phase: "handed" as const, files, mailto: "mailto:vendor@example.org?subject=%EA%B2%AC%EC%A0%81", body: "안녕하세요.", head: "받는 사람: vendor@example.org\n제목: 견적" } });
  const withDoc: State = { ...state, artifacts: { "doc-9": { id: "doc-9", workId: "w1", name: "견적.md", path: "/p/견적.md", format: "markdown", revision: 1 } as never } };
  const sha = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

  it("a browser that can share files gets 「첨부와 함께 공유」 with the file whose bytes match; a secret one never leaves", async () => {
    const share = vi.fn(async () => undefined);
    Object.assign(navigator, { share, canShare: () => true });
    const api = phoneApi(["read", "approve"]);
    render(<PhoneOutwardSend api={api} state={withDoc} card={handed([{ name: "견적.md", path: "/data/outward/x/견적.md", sha256: await sha("견적 요청 품목 3개") }, { name: "비밀.txt", path: "/data/outward/y/비밀.txt", sha256: "0".repeat(64), secret: true, warning: "비밀처럼 보이는 글" }])} />);
    const key = await screen.findByRole("button", { name: /첨부와 함께 공유 \(1\)/ });
    expect(screen.getByText(/비밀.txt」: 저장해 둔 비밀처럼 보이는 글이 들어 있어/)).toBeTruthy();
    fireEvent.click(key);
    await waitFor(() => expect(share).toHaveBeenCalled());
    const data = (share.mock.calls[0] as unknown as [ShareData])[0];
    expect(data.files!.map((file) => file.name)).toEqual(["견적.md"]);
    expect(data.text).toContain("vendor@example.org");
    expect(screen.getByRole("button", { name: /메일 앱에서 열기/ })).toBeTruthy();
  });

  it("a file changed after the draft is not attached; without file sharing the phone says where the files are", async () => {
    Object.assign(navigator, { share: undefined, canShare: undefined });
    expect(canShareFiles([new File(["x"], "x.txt")])).toBe(false);
    const api = phoneApi(["read", "approve"]);
    render(<PhoneOutwardSend api={api} state={withDoc} card={handed([{ name: "견적.md", path: "/x", sha256: "f".repeat(64) }])} />);
    await screen.findByText(/초안을 올린 뒤 파일이 바뀌어 붙이지 않습니다/);
    expect(screen.queryByRole("button", { name: /첨부와 함께 공유/ })).toBeNull();
  });
});

describe("「화면에서 열기」", () => {
  it("reads #card= once and takes it out of the address", () => {
    expect(cardLinkOf("#card=hold%3As1%3A1")).toBe("hold:s1:1");
    expect(cardLinkOf("#offer=abc")).toBeNull();
    window.history.replaceState(null, "", "/#card=hold%3As1%3A1");
    expect(takeCardLink()).toBe("hold:s1:1");
    expect(window.location.hash).toBe("");
  });

  it("지금 opens the linked card even when everything was seen, and marks it", async () => {
    window.history.replaceState(null, "", "/#card=question%3As2%3A1");
    takeCardLink();
    const list: CardsList = { cards: [card("hold"), card("question", { id: "question:s2:1" })], passages: [], at: 1 };
    localStorage.setItem("workbench.now.cards.seen", JSON.stringify(list.cards.map((entry) => `${entry.id}@${entry.revision}`)));
    render(<NowCards api={phoneApi(["read", "approve"], () => list)} state={state} onOpenSession={vi.fn()} />);
    await waitFor(() => expect(document.querySelector('.person-card[data-card="question:s2:1"]')?.classList.contains("phone-card-target")).toBe(true));
    // Review F8: the focus is on the card's heading, never on a choice (승인 / 범위에 추가).
    await waitFor(() => expect(document.activeElement?.classList.contains("person-card-headline")).toBe(true));
    expect(document.activeElement?.closest(".person-card-choice")).toBeNull();
    localStorage.clear();
  });

  it("a tab already open: a link arriving later (a hash change) marks that card too", async () => {
    const list: CardsList = { cards: [card("hold"), card("question", { id: "question:s2:1" })], passages: [], at: 1 };
    render(<NowCards api={phoneApi(["read", "approve"], () => list)} state={state} onOpenSession={vi.fn()} />);
    await waitFor(() => expect(document.querySelectorAll(".person-card").length).toBe(2));
    window.history.replaceState(null, "", "/#card=hold%3As1%3A1");
    takeCardLink();
    await waitFor(() => expect(document.querySelector('.person-card[data-card="hold:s1:1"]')?.classList.contains("phone-card-target")).toBe(true));
    localStorage.clear();
  });
});

describe("review F8: 「화면에서 열기」 in the messengers is off unless the person turns it on", () => {
  it("the row says what it sends; off by default; 켬 sends on: true", async () => {
    const api = phoneApi(null, (call) => (call.method === "GET" ? { on: false } : { on: (call.body as { on: boolean }).on }));
    render(<ScreenLinkSetting api={api} />);
    expect(screen.getByText(SCREEN_LINK_HINT)).toBeTruthy();
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(screen.getByRole("radio", { name: "끔" }).getAttribute("aria-checked") ?? (screen.getByRole("radio", { name: "끔" }) as HTMLInputElement).checked.toString()).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "켬" }));
    await waitFor(() => expect(api.calls.at(-1)).toEqual({ method: "POST", path: "/api/channels/screen-link", body: { on: true } }));
  });
});
