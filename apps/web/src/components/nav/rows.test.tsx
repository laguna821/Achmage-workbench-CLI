// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { Artifact, Session, Work } from "@workbench/contracts";
import { initialState } from "../../state.ts";
import type { Row } from "../../tree.ts";
import { TreeRow, sectionLead, type RowContext } from "./rows.tsx";
import { LinkContext, type LinkApi } from "../../links.ts";

afterEach(cleanup);

const work = { id: "w", title: "문서 정리", folderId: null, cwd: "/w", archivedAt: null } as unknown as Work;
const artifact = { id: "doc", workId: "w", name: "word-source.md", path: "/w/word-source.md", format: "markdown", revision: 10, updatedAt: 1 } as Artifact;
const agent = (id: string, extra: Partial<Session> = {}) =>
  ({ id, workId: "w", provider: "codex", purpose: "word-source.md · 문서 AI", status: "idle", unread: false, previewAt: null, seenAt: null, createdAt: 1, archivedAt: null, documentAgent: { artifactId: "doc", parentSessionId: null }, ...extra }) as Session;

function ctx(over: Partial<RowContext> = {}): RowContext {
  return {
    state: initialState, lookOf: () => ({}) as never, visibleSessionId: null, currentWorkId: null, currentDocId: null, focusId: null, tabId: null, renaming: null,
    startRename: vi.fn(), toggle: vi.fn(), activate: vi.fn(), onKey: vi.fn(), onPress: vi.fn(), onFocusRow: vi.fn(), onRename: vi.fn(), onRenameDone: vi.fn(),
    onMenu: vi.fn(), justDragged: () => false, newSession: vi.fn(), newPage: vi.fn(), ...over,
  };
}

describe("a document row with its AI", () => {
  it("shows its AI's one state mark at the row's end (engine colour never on a row); the row still opens the document", () => {
    const row: Row = { type: "doc", id: "doc", depth: 2, artifact, work, agents: [agent("ai", { previewAt: 9, seenAt: 1 })] };
    const activate = vi.fn();
    const { container } = render(<TreeRow row={row} ctx={ctx({ activate })} />);
    const element = container.querySelector<HTMLElement>('[data-row-id="doc"]')!;
    const trail = element.querySelector(".side-row-trail")!;
    expect(trail.querySelector(".engine-mark")).toBeNull();
    expect(trail.querySelector('.state-mark[data-state="unseen"]')).toBeTruthy();
    expect(element.getAttribute("aria-label")).toContain("문서 AI 새 답");
    fireEvent.click(element);
    expect(activate).toHaveBeenCalledWith(row);
  });

  it("a document without an AI shows no engine mark", () => {
    const row: Row = { type: "doc", id: "doc", depth: 2, artifact, work, agents: [] };
    const { container } = render(<TreeRow row={row} ctx={ctx()} />);
    expect(container.querySelector(".engine-mark")).toBeNull();
    expect(container.querySelector(".dot")).toBeNull();
  });

  it("a folded 문서 group carries the most pressing state of its documents' AIs", () => {
    const row: Row = { type: "docs", id: "docs:w", depth: 1, work, count: 6, open: false, agents: [agent("a"), agent("b", { status: "awaitingApproval" })] };
    const { container } = render(<TreeRow row={row} ctx={ctx()} />);
    expect(container.querySelector('.state-mark[data-state="attention"]')).toBeTruthy();
  });
});

describe("group labels", () => {
  it("draw a kind icon, the name and the count", () => {
    const row: Row = { type: "section", id: "chats:w", depth: 1, label: "대화", workId: "w", kind: "chat", count: 2 };
    const { container } = render(<TreeRow row={row} ctx={ctx()} />);
    const label = container.querySelector(".side-kind")!;
    expect(label.querySelector("svg")).toBeTruthy();
    expect(label.textContent).toBe("대화2");
    expect(label.querySelector(".side-kind-count")?.textContent).toBe("2");
  });
});

describe("a document row's menu", () => {
  it("has a ⋯ button that opens the row's menu beside it", () => {
    const row: Row = { type: "doc", id: "doc", depth: 2, artifact, work, agents: [] };
    const onMoreMenu = vi.fn(), activate = vi.fn();
    const { getByRole } = render(<TreeRow row={row} ctx={ctx({ onMoreMenu, activate })} />);
    const more = getByRole("button", { name: "word-source.md 더 보기" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(more);
    expect(onMoreMenu).toHaveBeenCalledWith(row, more);
    expect(activate).not.toHaveBeenCalled();
  });
});

describe("where the user is, and what a screen reader hears", () => {
  it("a folded 문서 group is the 'you are here' row for a document open on screen, with the AI's mark and a named state", () => {
    const row: Row = { type: "docs", id: "docs:w", depth: 1, work, count: 6, open: false, agents: [agent("a", { status: "awaitingApproval" })] };
    const state = { ...initialState, artifacts: { doc: artifact } };
    const { container } = render(<TreeRow row={row} ctx={ctx({ state, currentDocId: "doc" })} />);
    const element = container.querySelector<HTMLElement>('[data-row-id="docs:w"]')!;
    expect(element.classList.contains("current")).toBe(true);
    expect(element.getAttribute("aria-current")).toBe("location");
    expect(element.querySelector('.state-mark[data-state="attention"]')).toBeTruthy();
    expect(element.getAttribute("aria-label")).toBe("문서 6, 문서 AI 확인 필요");
  });

  it("names a new answer on the document row", () => {
    const row: Row = { type: "doc", id: "doc", depth: 2, artifact, work, agents: [agent("ai", { previewAt: 9, seenAt: 1 })] };
    const { container } = render(<TreeRow row={row} ctx={ctx()} />);
    expect(container.querySelector('[data-row-id="doc"]')!.getAttribute("aria-label")).toContain("새 답");
  });
});

// Re-review 1, next round 6: rows' accessible names were composed with middle dots
// ("자료 조사 · 대화, Claude, 확인 필요"); they are composed with commas.
describe("a row's accessible name", () => {
  it("has no middle dot: a conversation, a document AI, a project", () => {
    const rows: Row[] = [
      { type: "session", id: "s", depth: 2, session: agent("s", { documentAgent: undefined, purpose: "자료 조사", status: "awaitingApproval" }) } as Row,
      { type: "session", id: "ai", depth: 2, session: agent("ai") } as Row,
    ];
    for (const row of rows) {
      const { container } = render(<LinkContext.Provider value={{ state: initialState } as unknown as LinkApi}><TreeRow row={row} ctx={ctx()} /></LinkContext.Provider>);
      const element = container.querySelector<HTMLElement>(`[data-row-id="${row.id}"]`)!;
      expect(element.getAttribute("aria-label")).not.toContain("·");
      expect(element.title).not.toContain("·");
      cleanup();
    }
    const { container } = render(<LinkContext.Provider value={{ state: initialState } as unknown as LinkApi}><TreeRow row={rows[0]!} ctx={ctx()} /></LinkContext.Provider>);
    expect(container.querySelector("[data-row-id=s]")!.getAttribute("aria-label")).toBe("자료 조사, 대화, Codex, 확인 필요");
  });
});

// 0.6.4 W2: rows say what kind they are (data-kind, data-engine, data-status), so the design can tell them apart.
describe("W2: a row's kind", () => {
  const sessionRow = (session: Session): Row => ({ type: "session", id: session.id, depth: 2, session, work }) as Row;
  const kindOf = (row: Row) => {
    const { container } = render(<LinkContext.Provider value={{ state: initialState } as unknown as LinkApi}><TreeRow row={row} ctx={ctx({ words: true, listRow: true })} /></LinkContext.Provider>);
    const element = container.querySelector<HTMLElement>(`[data-row-id="${row.id}"]`)!;
    const out = { kind: element.dataset.kind, engine: element.dataset.engine, status: element.dataset.status };
    cleanup();
    return out;
  };
  it("a conversation, a team member's, a team plan's, a document AI, a page AI and a document each say theirs", () => {
    expect(kindOf(sessionRow(agent("c", { documentAgent: undefined, purpose: "자료 조사", provider: "claude", status: "running" } as Partial<Session>)))).toEqual({ kind: "chat", engine: "claude", status: "running" });
    expect(kindOf(sessionRow(agent("m", { documentAgent: undefined, teamMember: { teamId: "t", memberId: "m" } } as Partial<Session>))).kind).toBe("team-member");
    expect(kindOf(sessionRow(agent("p", { documentAgent: undefined, creator: { proposalId: "x" } } as Partial<Session>))).kind).toBe("team-plan");
    expect(kindOf(sessionRow(agent("d", { provider: "gemini" } as Partial<Session>)))).toEqual({ kind: "doc-agent", engine: "gemini", status: "idle" });
    expect(kindOf(sessionRow(agent("w", { documentAgent: undefined, pageAgent: { pageId: "x", parentSessionId: null } } as Partial<Session>))).kind).toBe("page-agent");
    expect(kindOf({ type: "doc", id: "doc", depth: 2, artifact, work, agents: [] }).kind).toBe("doc");
  });

  it("a long document name is cut in the middle (its end stays), the whole name and folder in the title", () => {
    const long = { ...artifact, name: "12-19 CMDS 하네스 엔지니어링.html", path: "/w/발표/12-19 CMDS 하네스 엔지니어링.html", format: "html" } as Artifact;
    const { container } = render(<TreeRow row={{ type: "doc", id: "doc", depth: 2, artifact: long, work, agents: [] }} ctx={ctx({ words: true })} />);
    const label = container.querySelector(".side-row-label")!;
    expect(label.classList.contains("name-cut")).toBe(true);
    expect(label.querySelector(".name-head")?.textContent).toBe("12-19 CMDS 하네스 엔지");
    expect(label.querySelector(".name-tail")?.textContent).toBe("니어링.html");
    expect(label.textContent).toBe(long.name);
    const title = container.querySelector<HTMLElement>('[data-row-id="doc"]')!.title;
    expect(title.split("\n").slice(0, 2)).toEqual([long.name, "발표"]);
  });
});

// 0.6.4 review, finding 6: since a document's AI is drawn with its document (W1), an AI that waits for an approval can
// sit inside the folded 「AI 작업 산출물」; the folded section must still say so.
describe("what a folded section says of its rows", () => {
  const artifact = { id: "doc", workId: "w", name: "계획.md", path: "/w/계획.md", format: "markdown", revision: 1 } as Artifact;
  const work = { id: "w", title: "강의" } as Work;
  const agent = (status: Session["status"]) => ({ id: `a-${status}`, workId: "w", provider: "codex", purpose: "계획.md · 문서 AI", status, queued: [], documentAgent: { artifactId: "doc", parentSessionId: null } }) as unknown as Session;
  const docRow = (agents: Session[]): Row => ({ type: "doc", id: "doc", depth: 2, artifact, work, agents });
  it("the most pressing state of a document's AI shows through, and nothing is said for one that is idle or done", () => {
    expect(sectionLead([docRow([agent("awaitingApproval")])], null)?.id).toBe("attention");
    expect(sectionLead([docRow([agent("idle")])], null)).toBeNull();
    expect(sectionLead([docRow([])], null)).toBeNull();
    // A running one says it runs; one that waits for the person outranks it.
    expect(sectionLead([docRow([agent("running")])], null)?.id).toBe("running");
    expect(sectionLead([docRow([agent("running")]), docRow([agent("awaitingApproval")])], null)?.id).toBe("attention");
  });
});
