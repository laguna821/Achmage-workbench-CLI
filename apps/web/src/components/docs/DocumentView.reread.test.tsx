// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Artifact, Session, Work } from "@workbench/contracts";
import type { Api } from "../../api.ts";
import { initialState, type State } from "../../state.ts";
import { ShownPanels, ShownPanelsContext } from "../../completion-notifications.ts";
import { AppearanceContext, DEFAULT_APPEARANCE } from "../../appearance.ts";
import { DocContext } from "../DocCards.tsx";
import DocumentView from "./DocumentView.tsx";

vi.mock("./OfficeEditor.tsx", async () => {
  const React = await import("react");
  return { OfficeEditor: React.forwardRef(() => React.createElement("div", { "data-testid": "office-editor" })) };
});

// The text editor is CodeMirror, which measures text jsdom cannot: a plain field stands in.
vi.mock("./MarkdownEditor.tsx", async () => {
  const React = await import("react");
  return { MarkdownEditor: ({ value, onChange, readOnly }: { value: string; onChange: (text: string) => void; readOnly?: boolean }) => React.createElement("textarea", { "data-testid": "source", value, readOnly, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }) };
});

// 0.6.4 H2: an HTML (or Markdown) tab in its rich editor kept a second copy of the whole document for the source and
// plain views, and read it again — the whole file, as JSON — after every save the editor made. With a large HTML
// document that is a read and a redraw of megabytes each time the editor saves by itself. While the rich editor has
// the page the copy is left alone; the app's own editor still follows a new revision as before.

beforeEach(() => { vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })); });
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

const work = { id: "w", title: "강의", cwd: "/w", folderId: null, archivedAt: null } as unknown as Work;
const doc = (format: Artifact["format"], name: string, revision: number) => ({ id: "doc", workId: "w", name, path: `/w/${name}`, format, revision, sha256: "", size: 4, diskState: "same", readBy: {}, createdAt: 1, updatedAt: 1 }) as Artifact;
const A = { id: "a", workId: "w", provider: "codex", purpose: "문서 AI", status: "idle", queued: [], archivedAt: null, model: null, effort: null, createdAt: 1, updatedAt: 1, documentAgent: { artifactId: "doc", parentSessionId: "main" } } as unknown as Session;

function open(format: Artifact["format"], name: string) {
  // The gateway answers with the revision it has now (a stand-in that always said "1" would be asked for ever).
  let current = 1;
  // `hold`: the next reads wait until it is released (a slow read of a large file).
  const held: { until: Promise<void> | null } = { until: null };
  const artifactText = vi.fn(async () => { if (held.until) await held.until; return { artifact: doc(format, name, current), revision: current, text: current === 1 ? "본문" : `본문 ${current}판`, editable: true, view: false }; });
  const known: Record<string, unknown> = {
    documentSession: vi.fn(async () => A), closeDocument: vi.fn(async () => undefined), artifactText,
    registerDocument: vi.fn(async (artifactId: string, input: { viewId: string; windowId: string; sessionId?: string | null }) => ({
      view: { artifactId, viewId: input.viewId, windowId: input.windowId, sessionId: input.sessionId ?? null, revision: 1, dirty: false, label: "", mode: "write", expiresAt: Date.now() + 60_000 }, writer: null, writeToken: "lease" })),
    resolveReferences: vi.fn(async (refs: unknown[]) => ({ refs })), documentViews: vi.fn(async () => ({ views: [] })),
  };
  const api: Api = new Proxy(known, {
    get: (target, key: string) => (key === "forDocument" ? () => api : key in target ? target[key] : key === "then" ? undefined : vi.fn(async () => ({}))),
  }) as unknown as Api;
  const models = [{ id: "fake", label: "Fake", description: null, efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: true }];
  const stateAt = (revision: number) => ({ ...initialState, ready: true, works: { w: work }, artifacts: { doc: doc(format, name, revision) }, sessions: { a: A }, prefs: {}, providers: { codex: { models }, claude: { models } } }) as unknown as State;
  // The app hands the view the same functions on every draw; new ones each time would make it read again by themselves.
  const reveal = { sessionId: "a" };
  const noop = () => undefined, sent = (async () => true) as never, none = async () => null, panels = new ShownPanels();
  const actions = new Proxy({}, { get: () => noop });
  const tree = (state: State) => (
    <AppearanceContext.Provider value={{ lookOf: (provider: "codex" | "claude") => DEFAULT_APPEARANCE[provider].light } as React.ContextType<typeof AppearanceContext>}>
    <ShownPanelsContext.Provider value={panels}>
    <DocContext.Provider value={{ state, actions } as never}>
      <DocumentView api={api} state={state} artifactId="doc" focusProposalId={null} work={work} session={A} onBack={noop}
        onSend={sent} onStop={noop} onAccess={noop} onPickTarget={none} onAiSettings={noop} onExternalSetup={noop}
        onOpenArtifact={noop} onToast={noop} revealAgent={reveal} onRevealDone={noop} />
    </DocContext.Provider>
    </ShownPanelsContext.Provider>
    </AppearanceContext.Provider>
  );
  const view = render(tree(stateAt(1)));
  /** The gateway says the document has a newer revision (the editor saved, or something else wrote it). */
  const newRevision = async (revision: number) => {
    current = revision;
    view.rerender(tree(stateAt(revision)));
    await act(async () => { await new Promise((done) => setTimeout(done, 30)); });
  };
  const hold = () => { let release = () => {}; held.until = new Promise<void>((done) => { release = done; }); return () => { held.until = null; release(); }; };
  return { artifactText, newRevision, hold };
}

/** The tab has opened and read what it reads at the start (the number of reads then is not this test's subject). */
async function opened(artifactText: ReturnType<typeof vi.fn>) {
  await waitFor(() => expect(artifactText).toHaveBeenCalled(), { timeout: 5_000 });
  await act(async () => { await new Promise((done) => setTimeout(done, 300)); });
  return artifactText.mock.calls.length;
}

it("an HTML tab in its rich editor does not read the whole document again each time the editor saves", async () => {
  const { artifactText, newRevision } = open("html", "안내.html");
  const atStart = await opened(artifactText);
  expect(screen.getByTestId("office-editor")).toBeTruthy();
  await newRevision(2);
  await newRevision(3);
  expect(artifactText).toHaveBeenCalledTimes(atStart);
});

it("the app's own editor still follows a newer revision made elsewhere", async () => {
  const { artifactText, newRevision } = open("text", "메모.txt");
  const atStart = await opened(artifactText);
  await newRevision(2);
  await waitFor(() => expect(artifactText.mock.calls.length).toBeGreaterThan(atStart));
});

// 0.6.4 review, finding 5: a re-read that follows a newer revision can arrive while the person is already typing
// (after leaving the rich editor the source view shows the kept copy first, and the read of a large file is slow).
// What was typed meanwhile was replaced without a trace.
it("what is typed while a newer revision is being read is kept, not replaced by the read", async () => {
  const { artifactText, newRevision, hold } = open("text", "메모.txt");
  const atStart = await opened(artifactText);
  const release = hold();
  await newRevision(2);
  await waitFor(() => expect(artifactText.mock.calls.length).toBeGreaterThan(atStart));
  fireEvent.change(screen.getByTestId("source"), { target: { value: "본문 그리고 방금 친 글" } });
  await act(async () => { release(); await new Promise((done) => setTimeout(done, 50)); });
  expect(screen.getByTestId<HTMLTextAreaElement>("source").value).toBe("본문 그리고 방금 친 글");
  expect(document.querySelector(".save-state")?.getAttribute("data-unsaved")).toBe("true");
});
