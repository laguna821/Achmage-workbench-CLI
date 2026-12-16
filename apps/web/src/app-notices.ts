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

/** The notices that are there now and were not before (both as comma lists of ids): what the bar says once. */
export function freshNotices(before: string, now: string): AppNoticeId[] {
  const was = new Set(before.split(",").filter(Boolean));
  return now.split(",").filter((id): id is AppNoticeId => Boolean(id) && !was.has(id));
}

/** The bar's one line for notices that just appeared: about a problem when there is one among them. */
export function noticeSaid(fresh: readonly AppNoticeId[]): { kind: "error" | "info"; text: string } {
  const about = fresh.find((id) => PROBLEM.has(id)) ?? fresh[0]!;
  return { kind: PROBLEM.has(about) ? "error" : "info", text: `${APP_NOTICE_TITLE[about]}. 알림에서 확인하세요.` };
}
