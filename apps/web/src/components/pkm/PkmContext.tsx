import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { failure } from "../../top-notice.ts";
import type { Artifact, PkmState, Session, VaultTree, Work } from "@workbench/contracts";
import type { Api } from "../../api.ts";
import { expandablePaths, pkmClient, type PkmClient, type PkmTarget } from "../../pkm.ts";
import type { MenuRequest } from "../ContextMenu.tsx";
import type { State } from "../../state.ts";

// What the PKM pieces (sidebar vault section, card lists, dialogs) share: the vault tree, which of
// its folders are unfolded, and the dialogs they open. The tree is fetched again whenever the
// gateway says the vault changed (`pkm.changed`), and after a reconnect.

const OPEN_KEY = "workbench.vaultOpen";

/** Dialogs of the PKM layer: attaching the vault, a page from a template. */
export type PkmDialog = { kind: "vault" } | { kind: "template"; workId: string; parentId: string | null } | { kind: "view"; id: string | null } | { kind: "rules" };

/** A notice, with an action ("되돌리기") when there is one. */
export type PkmToast = import("../../top-notice.ts").Note;

export type PkmApi = {
  api: Api;
  state: State;
  client: PkmClient;
  tree: VaultTree | null;
  /** Saved views (with counts), rules and where rules put works. */
  pkmState: PkmState | null;
  /** Vault folders unfolded in the sidebar. */
  unfolded: ReadonlySet<string>;
  toggle: (path: string) => void;
  /** "전체 펼치기" (true) or "전체 접기" (false): every vault folder at once, remembered like a toggle. */
  foldAll: (open: boolean) => void;
  dialog: PkmDialog | null;
  setDialog: (dialog: PkmDialog | null) => void;
  attach: (path: string) => Promise<boolean>;
  /** 0.6.4: what engines may write in the vault (읽기만 / 새 파일만 / 모두). */
  setVaultWrite: (value: import("@workbench/contracts").VaultWrite) => void;
  detach: () => void;
  rescan: () => void;
  onToast: (message: string | PkmToast) => void;
  /** What the centre shows now (a vault folder's cards, a note…), or null. */
  target: PkmTarget | null;
  /** Show cards or a note in the centre; null where the app cannot (the folder then only folds). */
  open: ((target: PkmTarget) => void) | null;
  /** Show a session's conversation (after a request was sent from a card list). */
  showSession: (work: Work, session: Session) => void;
  /** Show a work's conversation. */
  showWork: (work: Work) => void;
  /** The app menu (right-click on a card). */
  openMenu: (request: MenuRequest) => void;
  /** Open a page just made, unfolding its work's documents in the tree. */
  openArtifact: (artifact: Artifact) => void;
  /** A new project made at once in a folder (a folder's cards: 이 폴더에 새 프로젝트, 0.6.2 A2); absent where the app cannot. */
  newProject?: (folderId: string | null) => void;
};

/** Exported for the light conversation view: a finished turn woken into components gets the same context (Transcript). */
export const PkmContext = createContext<PkmApi | null>(null);

export function usePkm() {
  const value = useContext(PkmContext);
  if (!value) throw new Error("usePkm outside PkmProvider");
  return value;
}

/** For pieces that may render before the provider exists (tests, the fatal screen). */
export const useOptionalPkm = () => useContext(PkmContext);

/** Internal navigation belongs to the tab that rendered the link, not the globally focused pane. */
export function PkmNavigationScope({ target, onOpen, children }: { target: PkmTarget; onOpen: (target: PkmTarget) => void; children: ReactNode }) {
  const parent = usePkm();
  return <PkmContext.Provider value={{ ...parent, target, open: onOpen }}>{children}</PkmContext.Provider>;
}

export function PkmProvider({
  api,
  state,
  onToast,
  target = null,
  onOpen = null,
  onShowSession = () => undefined,
  onShowWork = () => undefined,
  onMenu = () => undefined,
  handle,
  onOpenArtifact = () => undefined,
  onNewProject,
  children,
}: {
  onOpenArtifact?: (artifact: Artifact) => void;
  onNewProject?: (folderId: string | null) => void;
  /** Filled with the current context, for the app's menus (which live outside the provider). */
  handle?: MutableRefObject<PkmApi | null>;
  onShowWork?: (work: Work) => void;
  onMenu?: (request: MenuRequest) => void;
  api: Api;
  state: State;
  onToast: (message: string | PkmToast) => void;
  target?: PkmTarget | null;
  onOpen?: ((target: PkmTarget) => void) | null;
  onShowSession?: (work: Work, session: Session) => void;
  children: ReactNode;
}) {
  const client = useMemo(() => pkmClient(api), [api]);
  const [tree, setTree] = useState<VaultTree | null>(null);
  const [pkmState, setPkmState] = useState<PkmState | null>(null);
  const [dialog, setDialog] = useState<PkmDialog | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const fail = useCallback((error: unknown) => toastRef.current(failure(error)), []);

  const vaultVersion = state.pkm.vault ?? 0;
  // A phone joined to the PC: the vault (볼트, 자료) stays the PC's — nothing of it is asked for (it was refused, every few seconds).
  const live = state.ready && state.connected && api.isRemote !== true;
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    client
      .tree()
      .then((next) => !cancelled && setTree(next))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, vaultVersion, live]);

  // Views, rules and placements: again when they change, and a moment after sessions change
  // (a view of running sessions counts them).
  const viewsVersion = `${state.pkm.views ?? 0}:${state.pkm.rules ?? 0}:${state.pkm.pins ?? 0}:${vaultVersion}`;
  const sessions = state.sessions;
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () =>
        void client
          .state()
          .then((next) => !cancelled && setPkmState(next))
          .catch(() => undefined),
      pkmState ? 400 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, viewsVersion, sessions, live]);

  const toggle = useCallback((path: string) => {
    setUnfolded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);
  const root = tree?.root ?? null;
  const foldAll = useCallback(
    (open: boolean) => {
      const next = new Set(open ? expandablePaths(root) : []);
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
      setUnfolded(next);
    },
    [root],
  );

  const value: PkmApi = {
    api,
    state,
    client,
    tree,
    pkmState,
    unfolded,
    toggle,
    foldAll,
    dialog,
    setDialog,
    attach: async (path) => {
      try {
        await client.attach(path);
        setTree(await client.tree());
        return true;
      } catch (error) {
        fail(error);
        return false;
      }
    },
    setVaultWrite: (value) =>
      void client
        .setVaultWrite(value)
        .then(() => client.tree().then(setTree))
        .catch(fail),
    detach: () =>
      void client
        .detach()
        .then(() => client.tree().then(setTree))
        .catch(fail),
    rescan: () => void client.rescan().catch(fail),
    onToast,
    target,
    open: onOpen,
    showSession: onShowSession,
    showWork: onShowWork,
    openMenu: onMenu,
    openArtifact: onOpenArtifact,
    ...(onNewProject ? { newProject: onNewProject } : {}),
  };
  if (handle) handle.current = value;
  return <PkmContext.Provider value={value}>{children}</PkmContext.Provider>;
}
