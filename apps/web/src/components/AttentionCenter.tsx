import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ATTENTION_LABEL, type AttentionKind } from "@workbench/contracts";
import type { AttentionInbox } from "../completion-notifications.ts";
import type { AppNotice } from "../app-notices.ts";
import type { State } from "../state.ts";
import { Icon } from "./Icon.tsx";
import { restoreSurfaceFocus } from "./controls/menu-navigation.ts";
import "../styles/attention.css";

const kindLabel: Record<AttentionKind, string> = { completed: "완료", failed: "실패", input_needed: "입력 필요" };

/** 0.6.4 W7: when a notification came, in words: 「오늘 오후 2:00」 today, 「12월 10일」 this year, 「2025년 1월 3일」 before. */
export function attentionWhen(at: number, now = Date.now()): string {
  const day = new Date(at), today = new Date(now);
  if (day.toDateString() === today.toDateString()) return `오늘 ${day.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" })}`;
  const date = `${day.getMonth() + 1}월 ${day.getDate()}일`;
  return day.getFullYear() === today.getFullYear() ? date : `${day.getFullYear()}년 ${date}`;
}
export function AttentionCenter({ inbox, state, onOpen, onClose, appNotices = [] }: {
  inbox: AttentionInbox; state: Pick<State, "sessions" | "works">; onOpen: (id: string) => Promise<void>; onClose: () => void;
  /** 0.6.4: what the app itself has to say until it is settled (app-notices.ts), listed first with its ways out. */
  appNotices?: readonly AppNotice[];
}) {
  const feed = useSyncExternalStore(inbox.subscribe, inbox.getState);
  const [unreadOnly, setUnreadOnly] = useState(false), [busy, setBusy] = useState<string | null>(null), [cleared, setCleared] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null), opener = useRef(document.activeElement), working = useRef(false);
  useLayoutEffect(() => { const surface = dialog.current; surface?.showModal(); return () => restoreSurfaceFocus(opener.current, surface); }, []);
  const act = async (id: string, action: () => Promise<void>) => {
    if (working.current) return; working.current = true; setBusy(id); inbox.clearError();
    try { await action(); } catch (error) { inbox.reportError(error); }
    finally { working.current = false; setBusy(null); }
  };
  // 모두 읽음 (0.5.5): one host call. An approval or a question still open is not cleared; the key says how many stayed.
  const readAll = () => act("all", async () => {
    setCleared(null);
    const result = await inbox.readAll(); if (!result) return;
    const stayed = result.kept ? `확인이 필요한 ${result.kept}건은 남겼습니다.` : "";
    setCleared(result.read ? `${result.read}건을 읽음으로 표시했습니다.${stayed ? " " + stayed : ""}` : stayed || "읽지 않은 알림이 없습니다.");
  });
  const shown = feed.list.events.filter(entry => !unreadOnly || entry.readAt === null);
  return <dialog ref={dialog} className="attention-center" aria-labelledby="attention-center-title" onCancel={event => { event.stopPropagation(); onClose(); }}>
    <header><div><h2 id="attention-center-title">알림</h2><p aria-live="polite">읽지 않음 {feed.list.unread}개{appNotices.length ? ` · 앱 안내 ${appNotices.length}건` : ""}</p></div><button type="button" className="icon-button" aria-label="알림 닫기" onClick={onClose}><Icon name="x" /></button></header>
    <div className="attention-center-filter"><label><input type="checkbox" checked={unreadOnly} onChange={event => setUnreadOnly(event.target.checked)} /> 읽지 않은 알림만</label><span className="attention-center-keys"><button type="button" className="ghost-button small" aria-busy={busy === "all" ? true : undefined} disabled={busy !== null || feed.supported !== true || !feed.list.unread} title="확인이 필요한 승인·질문은 답할 때까지 남습니다" onClick={() => void readAll()}>모두 읽음</button>
      {/* 0.6.4 W7: in the header row, not on a line of its own. */}
      {inbox.canSnoozeAll() && <button type="button" className="ghost-button small" disabled={busy !== null || feed.supported !== true} onClick={() => void act("snooze", async () => { await inbox.snoozeProject(null); setCleared("내일까지 모든 프로젝트의 알림을 미뤘습니다. 승인과 질문은 계속 열려 있습니다."); })}>모든 알림 내일까지 미루기</button>}
      <button type="button" className="ghost-button small" disabled={feed.loading || feed.supported !== true} onClick={() => void inbox.refresh()}>새로고침</button></span></div>
    {cleared ? <p className="attention-center-cleared" role="status">{cleared}</p> : null}
    {feed.error ? <div className="attention-center-error" role="alert">{feed.error}<button type="button" className="text-button" onClick={inbox.clearError}>닫기</button></div> : null}
    <div className="attention-center-list" aria-busy={feed.loading}>
      {feed.supported === false ? <p className="attention-center-empty">이 호스트는 알림 목록을 지원하지 않습니다. 기존 완료·확인 알림은 계속 사용할 수 있습니다.</p> : feed.supported === null ? <p className="attention-center-empty">호스트의 알림을 불러오는 중…</p> : !shown.length && !appNotices.length ? <p className="attention-center-empty">{unreadOnly ? "읽지 않은 알림이 없습니다." : "아직 알림이 없습니다."}</p> : null}
      {/* 0.6.4: the app's own standing notices — never read away, their words never cut, their ways out always shown. */}
      {appNotices.map(notice => <article className="attention-entry app-notice" key={notice.id} aria-label={`${notice.title}, 앱 안내`} data-kind="app" data-level={notice.kind} data-unread="" role={notice.kind === "error" ? "alert" : undefined}>
        <div className="attention-entry-main">
          <span className="attention-mark" data-kind="app">{notice.kind === "error" ? "문제" : "안내"}</span>
          <span className="attention-entry-title">{notice.title}</span>
          <span className="attention-entry-line">{notice.text}</span>
        </div>
        <div className="attention-entry-actions">{notice.actions.map(action => <button type="button" className="button small" key={action.label} onClick={action.run}>{action.label}</button>)}</div>
      </article>)}
      {shown.map(entry => {
        const session = state.sessions[entry.taskRef.sessionId], work = state.works[entry.workId];
        // 0.6.4 W7: one row of two lines at most — the state mark and 「프로젝트 · 대화」 (the row opens the 원문), under it what
        // happened and when; 미루기 and 읽음 small at the row's end (shown on hover and focus, always reachable by keyboard).
        const title = `${work?.title ?? "프로젝트"}${session ? ` · ${session.purpose}` : " · 이전 대화"}`;
        const when = attentionWhen(entry.createdAt);
        const unread = entry.readAt === null, handled = entry.kind === "input_needed" && entry.resolvedAt !== null;
        const snoozed = Boolean(entry.snoozedUntil && entry.snoozedUntil > Date.now());
        const openIt = () => void act(entry.id, () => onOpen(entry.id));
        return <article className={`attention-entry${unread ? " unread" : ""}`} key={entry.id} aria-label={`${kindLabel[entry.kind]} 알림`} data-kind={entry.kind} data-unread={unread ? "" : undefined}>
          <button type="button" className="attention-entry-main" disabled={busy !== null} aria-busy={busy === entry.id ? true : undefined}
            aria-label={`${title}, ${kindLabel[entry.kind]}, ${unread ? "읽지 않음" : "읽음"}${handled ? ", 처리됨" : ""}, ${when}, 원문 열기`}
            title={`${ATTENTION_LABEL[entry.kind]}\n${new Date(entry.createdAt).toLocaleString()}\n누르면 원문을 엽니다`}
            onClick={openIt} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); openIt(); } }}>
            <span className="attention-mark" data-kind={entry.kind}>{kindLabel[entry.kind]}</span>
            <span className="attention-entry-title">{title}</span>
            <span className="attention-entry-line"><span>{busy === entry.id ? "처리 중…" : ATTENTION_LABEL[entry.kind]}{handled ? " · 처리됨" : ""}</span> <time dateTime={new Date(entry.createdAt).toISOString()}>{when}</time></span>
          </button>
          <span className="attention-entry-actions">
            <button type="button" className="ghost-button small" disabled={busy !== null || snoozed} aria-label={snoozed ? "내일까지 프로젝트 알림 보류 중" : "프로젝트 알림 내일까지 미루기"} title={snoozed ? "내일까지 프로젝트 알림 보류 중" : "프로젝트 알림 내일까지 미루기"} onClick={() => void act(entry.id, () => inbox.snoozeProject(entry.workId))}>{snoozed ? "보류 중" : "미루기"}</button>
            {unread ? <button type="button" className="ghost-button small" disabled={busy !== null} aria-label="읽음 표시" title="읽음 표시 (승인이나 취소가 아닙니다)" onClick={() => void act(entry.id, () => inbox.read(entry.id))}>읽음</button> : null}
          </span>
          {entry.deliveryError ? <details className="attention-delivery"><summary>시스템 알림 전달 상태</summary>{entry.deliveryError}</details> : null}
        </article>;
      })}
    </div>
    <footer>읽음 표시는 실행 승인이나 요청 취소가 아닙니다. 필요한 응답은 원문에서 선택합니다.</footer>
  </dialog>;
}
