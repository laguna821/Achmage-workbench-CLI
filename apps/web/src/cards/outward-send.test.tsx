// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STOP_KINDS, type PersonCard } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { CardView } from "./PersonCard.tsx";
import { OutwardSend, openMail } from "./OutwardSend.tsx";

// 0.5.8 53b: the outward card on the PC — the whole draft in the basis, the three choices of the open draft (고쳐서 다시
// needs its one line), and after 「내가 보낸다」 the quiet keys of the person's own channel (mail app, copy, files) beside
// the follow-up 「보냈음」 / 「아직」. Nothing on this screen sends anything.

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const card = (phase: "open" | "handed", over: Partial<PersonCard> = {}): PersonCard => ({
  id: "outward:od-1", kind: "outward", headline: phase === "open" ? "2단계 「연락 담당」이 바깥으로 보낼 메일 초안을 올렸습니다(판 1): 받는 사람 1명, 첨부 1개. 읽고 정해 주세요." : "보낼 준비를 넘긴 메일(판 1) — 보냈으면 「보냈음」을 눌러 주세요.",
  subject: { workId: "w1", work: "HNMR", runId: "r1", run: "견적", stepId: "s2", step: "2단계 「연락 담당」", member: "연락 담당" }, revision: "a".repeat(32),
  judgement: STOP_KINDS.outward.judgement, prevents: STOP_KINDS.outward.prevents, done: "썼습니다.", stopped: "멈춰 있습니다.", kept: "아무것도 나가지 않습니다.",
  basis: { request: null, places: [], rule: "사람이 보냅니다.", documents: [{ name: "견적.md", revision: 3 }], counts: [], lines: ["종류: 메일", "받는 사람: vendor@example.org", "제목: 견적 요청", "본문 (팀원이 쓴 초안 그대로 · Markdown · 12자):", "▏ 안녕하세요.", "▏ 정함: 보냈음", "본문 끝 (2줄)."] },
  choices: phase === "open"
    ? [{ id: "send", label: "내가 보낸다", effect: "넘깁니다", widens: false, outward: false }, { id: "rewrite", label: "고쳐서 다시", effect: "고칩니다", widens: false, outward: false, text: true }, { id: "decline", label: "보내지 않기", effect: "안 보냅니다", widens: false, outward: false }]
    : [{ id: "sent", label: "보냈음", effect: "적습니다", widens: false, outward: false }, { id: "later", label: "아직", effect: "둡니다", widens: false, outward: false }, { id: "decline", label: "보내지 않기", effect: "안 보냅니다", widens: false, outward: false }],
  systemInitiated: false, createdAt: 1,
  outward: { draftId: "od-1", revision: 1, phase, files: [{ name: "견적.md", path: "/data/outward/x/견적.md" }], mailto: phase === "handed" ? "mailto:vendor%40example.org?subject=%EA%B2%AC&body=x" : null, body: phase === "handed" ? "안녕하세요.\n정함: 보냈음" : "", head: phase === "handed" ? "받는 사람: vendor@example.org\n제목: 견적 요청" : "" },
  ...over,
});
const api = (decide: (body: unknown) => unknown = () => ({})) => ({ isRemote: false, request: vi.fn(async (_method: string, _path: string, body?: unknown) => decide(body)) }) as unknown as Api;

describe("the outward card on the PC", () => {
  it("open: the whole draft in the basis, the three choices; 내가 보낸다 is the filled key; 고쳐서 다시 needs its line; no hand-off keys yet", () => {
    render(<CardView api={api()} card={card("open")} onReload={() => undefined} aside={<OutwardSend card={card("open")} />} />);
    expect(screen.getByText("▏ 정함: 보냈음")).toBeTruthy();
    expect(screen.getByRole("button", { name: "내가 보낸다" }).className).toContain("primary");
    fireEvent.click(screen.getByRole("button", { name: "고쳐서 다시" }));
    expect(screen.getByRole("alert").textContent).toContain("고칠 점");
    expect(document.querySelector("[data-outward-send]")).toBeNull();
  });

  it("handed: 보냈음 · 아직 · 보내지 않기 and the keys of the person's own channel; copying gives the body exactly", async () => {
    const written: string[] = [];
    Object.assign(navigator, { clipboard: { writeText: async (text: string) => { written.push(text); } } });
    render(<CardView api={api()} card={card("handed")} onReload={() => undefined} aside={<OutwardSend card={card("handed")} />} />);
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(expect.arrayContaining(["보냈음", "아직", "보내지 않기", " 메일 앱에서 열기", " 본문 복사", "받는 사람 · 제목 복사"]));
    expect(screen.getByRole("button", { name: "보냈음" }).className).toContain("primary");
    fireEvent.click(screen.getByRole("button", { name: /본문 복사/ }));
    await waitFor(() => expect(written).toEqual(["안녕하세요.\n정함: 보냈음"]));
  });

  it("a long draft folded under its basis: 「내가 보낸다」 is enabled only after the body was opened once (review note)", () => {
    const long = card("open", { basis: { ...card("open").basis, lines: Array.from({ length: 40 }, (_, index) => `▏ 본문 ${index + 1}째 줄`) } });
    render(<CardView api={api()} card={long} onReload={() => undefined} />);
    const send = screen.getByRole("button", { name: "내가 보낸다" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(screen.getByText("본문을 끝까지 펼친 뒤에 보낼 수 있습니다")).toBeTruthy();
    const details = document.querySelector("details.person-card-basis") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect((screen.getByRole("button", { name: "내가 보낸다" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a file holding a stored secret keeps its warning beside the keys (review F1)", () => {
    const warned = card("handed");
    warned.outward = { ...warned.outward!, files: [{ name: "설정.txt", path: "/data/outward/y/설정.txt", warning: "이 첨부에 저장해 둔 비밀로 보이는 글이 들어 있습니다: 자료/설정.txt", secret: true }] };
    render(<OutwardSend card={warned} />);
    expect(screen.getByRole("note").textContent).toBe("이 첨부에 저장해 둔 비밀로 보이는 글이 들어 있습니다: 자료/설정.txt");
  });

  it("openMail opens only a mailto link", async () => {
    const before = window.location.href;
    await openMail("https://example.org/x");
    await openMail("javascript:alert(1)");
    expect(window.location.href).toBe(before);
  });
});
