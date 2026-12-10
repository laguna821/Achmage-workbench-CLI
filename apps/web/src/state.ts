import {
  applyItemEvent,
  type AgentBrowserStatus,
  type Artifact,
  type DocumentTools,
  type Handoff,
  type Proposal,
  type Folder,
  type Provider,
  type ProviderStatus,
  type Schedule,
  type SequencedEvent,
  type Session,
  type SessionLink,
  type Snapshot,
  type TranscriptItem,
  type UiPrefs,
  type Work,
  type Workspace,
} from "@workbench/contracts";

export type Transcript = { items: TranscriptItem[]; seq: number };

export type State = {
  ready: boolean;
  connected: boolean;
  hostLabel: string;
  hostId: string;
  seq: number;
  folders: Record<string, Folder>;
  works: Record<string, Work>;
  workspaces: Record<string, Workspace>;
  sessions: Record<string, Session>;
  providers: Partial<Record<Provider, ProviderStatus>>;
  transcripts: Record<string, Transcript>;
  /**
   * Conversations off screen whose items wait aside (perf G1, live-events.ts): their entry in `transcripts` is
   * behind what the gateway has. What reads a conversation it does not show reads it from the gateway instead.
   */
  aside: Record<string, true>;
  prefs: UiPrefs;
  artifacts: Record<string, Artifact>;
  /** Documents taken out of their projects ("삭제"), restorable from 보관함. */
  removedArtifacts: Record<string, Artifact>;
  proposals: Record<string, Proposal>;
  handoffs: Record<string, Handoff>;
  /** Linked sessions ("세션 잇기"), live and ended. */
  links: Record<string, SessionLink>;
  /** "예약 작업" of every session. */
  schedules: Schedule[];
  /** The resource manager's line (0.5.3): null until the gateway has said it. */
  resources: import("@workbench/contracts").ResourceState | null;
  tools: DocumentTools | null;
  browser: AgentBrowserStatus | null;
  /** Last `pkm.changed` version per scope (vault, views, rules, pins…): screens refetch on change. */
  pkm: Record<string, number>;
};

export const initialState: State = {
  ready: false,
  connected: false,
  hostLabel: "",
  hostId: "",
  seq: 0,
  folders: {},
  works: {},
  workspaces: {},
  sessions: {},
  providers: {},
  transcripts: {},
  aside: {},
  prefs: {},
  artifacts: {},
  removedArtifacts: {},
  proposals: {},
  handoffs: {},
  links: {},
  schedules: [],
  resources: null,
  tools: null,
  browser: null,
  pkm: {},
};

export type Action =
  | { type: "provider"; status: ProviderStatus }
  | { type: "snapshot"; snapshot: Snapshot }
  | { type: "event"; event: SequencedEvent }
  /** Live events of one frame (live-events.ts), applied in their order: the same state as one "event" each. */
  | { type: "events"; events: SequencedEvent[]; shown?: string }
  /** A conversation off screen: its items wait (live-events.ts); its loaded transcript is behind until it is shown. */
  | { type: "aside"; sessionId: string }
  | { type: "transcript"; sessionId: string; transcript: Transcript }
  | { type: "connected"; connected: boolean }
  | { type: "prefs"; prefs: UiPrefs }
  /**
   * Show a session of a work at once (opening a work, a session just started from home); the
   * gateway's events confirm it. No other session is on screen meanwhile to be marked read.
   */
  | { type: "focus"; work: Work; session: Session };

const byId = <T extends { id: string }>(list: T[]) => Object.fromEntries(list.map((entry) => [entry.id, entry]));

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "provider": {
      const before = state.providers[action.status.provider];
      if ((before?.statusRevision ?? 0) > (action.status.statusRevision ?? 0)) return state;
      return { ...state, providers: { ...state.providers, [action.status.provider]: action.status } };
    }
    case "snapshot": {
      const { snapshot } = action;
      return {
        ...state,
        ready: true,
        hostLabel: snapshot.hostLabel,
        hostId: snapshot.hostId,
        seq: snapshot.seq,
        folders: byId(snapshot.folders),
        works: byId(snapshot.works),
        workspaces: byId(snapshot.workspaces ?? []),
        sessions: byId(snapshot.sessions),
        providers: Object.fromEntries(snapshot.providers.map((status) => [status.provider, status])),
        // Loaded transcripts may have missed events; they are refetched on demand.
        transcripts: {},
        aside: {},
        prefs: snapshot.prefs ?? {},
        artifacts: byId(snapshot.artifacts ?? []),
        removedArtifacts: byId(snapshot.removedArtifacts ?? []),
        proposals: byId(snapshot.proposals ?? []),
        handoffs: byId(snapshot.handoffs ?? []),
        links: byId(snapshot.links ?? []),
        schedules: snapshot.schedules ?? [],
        resources: snapshot.resources ?? null,
        tools: snapshot.tools ?? null,
        browser: snapshot.browser ?? null,
      };
    }
    case "connected":
      return { ...state, connected: action.connected };
    case "prefs":
      return { ...state, prefs: action.prefs };
    case "focus": {
      const work = state.works[action.work.id] ?? action.work;
      return {
        ...state,
        works: { ...state.works, [work.id]: { ...work, activeSessionId: action.session.id } },
        sessions: state.sessions[action.session.id] ? state.sessions : { ...state.sessions, [action.session.id]: action.session },
      };
    }
    case "events":
    {
      const next = action.events.reduce((current, event) => reducer(current, { type: "event", event }), state);
      if (!action.shown || !next.aside[action.shown]) return next;
      const { [action.shown]: _shown, ...aside } = next.aside;
      return { ...next, aside };
    }
    case "aside":
      return state.aside[action.sessionId] ? state : { ...state, aside: { ...state.aside, [action.sessionId]: true } };
    case "transcript":
      return { ...state, transcripts: { ...state.transcripts, [action.sessionId]: action.transcript } };
    case "event": {
      const { event } = action;
      const next = { ...state, seq: Math.max(state.seq, event.seq) };
      switch (event.type) {
        case "folder.upserted":
          return { ...next, folders: { ...state.folders, [event.folder.id]: event.folder } };
        case "folder.removed": {
          const { [event.folderId]: _removed, ...folders } = state.folders;
          return { ...next, folders };
        }
        case "work.upserted":
          return { ...next, works: { ...state.works, [event.work.id]: event.work } };
        case "session.removed": {
          const id = event.sessionId;
          const { [id]: _closed, ...sessions } = state.sessions;
          const { [id]: _items, ...transcripts } = state.transcripts;
          return { ...next, sessions, transcripts, schedules: state.schedules.filter(s => s.sessionId !== id),
            handoffs: Object.fromEntries(Object.entries(state.handoffs).filter(([, h]) => h.sourceSessionId !== id && h.targetSessionId !== id)),
            links: Object.fromEntries(Object.entries(state.links).filter(([, l]) => !l.participants.includes(id))) };
        }
        case "work.removed": {
          const ids = new Set(Object.values(state.sessions).filter(session => session.workId === event.workId).map(session => session.id));
          const artifacts = new Set(Object.values(state.artifacts).filter(artifact => artifact.workId === event.workId).map(artifact => artifact.id));
          return { ...next,
            works: Object.fromEntries(Object.entries(state.works).filter(([id]) => id !== event.workId)),
            workspaces: Object.fromEntries(Object.entries(state.workspaces).filter(([, space]) => space.workId !== event.workId)),
            sessions: Object.fromEntries(Object.entries(state.sessions).filter(([id]) => !ids.has(id))),
            transcripts: Object.fromEntries(Object.entries(state.transcripts).filter(([id]) => !ids.has(id))),
            artifacts: Object.fromEntries(Object.entries(state.artifacts).filter(([id]) => !artifacts.has(id))),
            removedArtifacts: Object.fromEntries(Object.entries(state.removedArtifacts).filter(([, artifact]) => artifact.workId !== event.workId)),
            proposals: Object.fromEntries(Object.entries(state.proposals).filter(([, proposal]) => !artifacts.has(proposal.artifactId))),
            handoffs: Object.fromEntries(Object.entries(state.handoffs).filter(([, handoff]) => !ids.has(handoff.sourceSessionId) && !ids.has(handoff.targetSessionId))),
            links: Object.fromEntries(Object.entries(state.links).filter(([, link]) => !link.participants.some(id => ids.has(id)))),
            schedules: state.schedules.filter(schedule => !ids.has(schedule.sessionId)),
          };
        }
        case "workspace.upserted":
          return { ...next, workspaces: { ...state.workspaces, [event.workspace.id]: event.workspace } };
        case "session.upserted":
          return { ...next, sessions: { ...state.sessions, [event.session.id]: event.session } };
        case "prefs.updated":
          return { ...next, prefs: event.prefs };
        case "artifact.upserted": {
          const { [event.artifact.id]: _restored, ...removedArtifacts } = state.removedArtifacts;
          return { ...next, artifacts: { ...state.artifacts, [event.artifact.id]: event.artifact }, removedArtifacts };
        }
        case "artifact.removed": {
          const { [event.artifact.id]: _gone, ...artifacts } = state.artifacts;
          return { ...next, artifacts, removedArtifacts: { ...state.removedArtifacts, [event.artifact.id]: event.artifact } };
        }
        case "artifact.purged": {
          const { [event.artifactId]: _purged, ...removedArtifacts } = state.removedArtifacts;
          return { ...next, removedArtifacts };
        }
        case "proposal.upserted":
          return { ...next, proposals: { ...state.proposals, [event.proposal.id]: event.proposal } };
        case "tools.status":
          return { ...next, tools: event.tools };
        case "browser.status":
          return { ...next, browser: event.status };
        case "handoff.upserted":
          return { ...next, handoffs: { ...state.handoffs, [event.handoff.id]: event.handoff } };
        case "link.upserted":
          return { ...next, links: { ...state.links, [event.link.id]: event.link } };
        case "schedules.changed":
          return { ...next, schedules: event.schedules };
        case "resources.changed":
          return { ...next, resources: event.state };
        case "pkm.changed":
          return { ...next, pkm: { ...state.pkm, [event.scope]: event.version } };
        case "project.changed": {
          // A project's note or the stages changed: a counter per project ("*" for the stages).
          const key = `project:${event.workId ?? "*"}`;
          return { ...next, pkm: { ...state.pkm, [key]: (state.pkm[key] ?? 0) + 1 } };
        }
        case "bots.changed": {
          // A proposal, team or run changed (0.5.7): one counter for every screen ("bots") and one per project.
          const key = `bots:${event.workId ?? "*"}`;
          return { ...next, pkm: { ...state.pkm, bots: (state.pkm.bots ?? 0) + 1, [key]: (state.pkm[key] ?? 0) + 1 } };
        }
        case "experts.changed":
          // An expert, its role note, memory or a mission changed (0.5.7 C4): one counter the expert screens read again on.
          return { ...next, pkm: { ...state.pkm, experts: (state.pkm.experts ?? 0) + 1 } };
        case "connections.changed":
          // 0.6.2 D: a choice, a status read or a sign-in of the person's tools: 설정 › 연결 and the key button read again.
          return { ...next, pkm: { ...state.pkm, connections: (state.pkm.connections ?? 0) + 1 } };
        case "provider.status":
          return reducer(next, { type: "provider", status: event.status });
        case "item.upserted":
        case "item.delta": {
          const transcript = state.transcripts[event.sessionId];
          // Not loaded yet, or already contained in the fetched transcript.
          if (!transcript || event.seq <= transcript.seq) return next;
          return {
            ...next,
            transcripts: {
              ...state.transcripts,
              [event.sessionId]: { items: applyItemEvent(transcript.items, event), seq: event.seq },
            },
          };
        }
      }
      return next;
    }
  }
}

export const isBusy = (session: Session | undefined) =>
  Boolean(session && session.status !== "idle" && session.status !== "error");

/**
 * The engine is working on a turn (the input's progress line): not while it waits for the user's
 * approval (the approval capsule says that), nor once it is stopping, finished or failed.
 */
export const turnRunning = (session: Session | null | undefined) => session?.status === "starting" || session?.status === "running";

export function sessionsOf(state: State, workId: string) {
  return Object.values(state.sessions)
    .filter((session) => session.workId === workId)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function folderPath(state: State, folderId: string | null): Folder[] {
  const path: Folder[] = [];
  let current = folderId ? state.folders[folderId] : undefined;
  while (current) {
    path.unshift(current);
    current = current.parentId ? state.folders[current.parentId] : undefined;
  }
  return path;
}
