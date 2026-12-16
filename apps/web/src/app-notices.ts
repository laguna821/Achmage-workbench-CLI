/**
 * What the app itself has to say until it is settled: a layout that could not be saved, the access default that
 * changed with 0.6.4, a secret store that would not open. Until 0.6.4 each stood on a row of its own under the top
 * bar, which pushed the whole window down for as long as it lasted (owner: "그런거야말로 알림으로 띄워야지"). They are
 * listed in 알림 now, first, with their ways out; the bell counts them, and the bar says once that one is there.
 */
export type AppNoticeId = "layout" | "access" | "vault";
export type AppNotice = { id: AppNoticeId; kind: "error" | "info"; title: string; text: string; actions: { label: string; run: () => void }[] };

/** What each is called, in 알림 and in the bar's one line. */
export const APP_NOTICE_TITLE: Record<AppNoticeId, string> = {
  layout: "화면 배치를 저장하지 못했습니다",
  access: "새 대화의 권한 기본값이 바뀌었습니다",
  vault: "비밀 보관함을 열지 못했습니다",
};
/** A problem; the changed default is only told. */
const PROBLEM: ReadonlySet<string> = new Set<AppNoticeId>(["layout", "vault"]);

const ALL: readonly AppNoticeId[] = ["layout", "access", "vault"];
const SAID_KEY = "workbench.appNoticesSaid";
/** What was said in this run, for where the browser's storage is refused: the notice is still said once per run. */
let saidHere: AppNoticeId[] | null = null;

/** The notices the bar has said and whose cause has not gone away since; kept across restarts. */
export function readNoticesSaid(): AppNoticeId[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(SAID_KEY) ?? "[]");
    return Array.isArray(kept) ? ALL.filter((id) => kept.includes(id)) : [];
  } catch { return saidHere ?? []; }
}
export function writeNoticesSaid(said: readonly AppNoticeId[]): void {
  saidHere = [...said];
  try { localStorage.setItem(SAID_KEY, JSON.stringify(said)); } catch { /* storage refused: `saidHere` holds it for this run */ }
}

/**
 * What the bar says now (`fresh`) and what is remembered as said. A notice is said once for as long as its cause
 * lasts: not again at the next start (owner, about the secret store's notice: "여전히 위에 가려서 뜨는데"), nor after a
 * moment in which the screen held it back (a title being edited), and again only after its cause went away and came back.
 *   said      what was remembered
 *   shown     the notices on screen now
 *   standing  the notices whose cause is there, shown or not
 *   known     the notices whose cause the app can tell at this moment; until it can, that notice is not forgotten
 */
export function noticesToSay(said: readonly string[], shown: readonly AppNoticeId[], standing: readonly AppNoticeId[], known: readonly AppNoticeId[]): { fresh: AppNoticeId[]; said: AppNoticeId[] } {
  const kept = ALL.filter((id) => said.includes(id) && (standing.includes(id) || !known.includes(id)));
  const fresh = shown.filter((id) => !kept.includes(id));
  return { fresh, said: [...kept, ...fresh] };
}

/** The bar's one line for notices that just appeared: about a problem when there is one among them. */
export function noticeSaid(fresh: readonly AppNoticeId[]): { kind: "error" | "info"; text: string } {
  const about = fresh.find((id) => PROBLEM.has(id)) ?? fresh[0]!;
  return { kind: PROBLEM.has(about) ? "error" : "info", text: `${APP_NOTICE_TITLE[about]}. 알림에서 확인하세요.` };
}
