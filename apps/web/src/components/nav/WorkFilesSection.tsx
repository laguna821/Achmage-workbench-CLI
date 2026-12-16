import { useMemo, useState } from "react";
import type { Work } from "@workbench/contracts";
import { workDocs, type Row } from "../../tree.ts";
import type { MenuEntry, MenuRequest } from "../ContextMenu.tsx";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Icon } from "../Icon.tsx";
import { InsideSection } from "./InsideSection.tsx";
import { insideSections } from "./model.ts";
import { RowMenu } from "./RowMenu.tsx";
import { TreeRow, sectionLead, type RowContext } from "./rows.tsx";
import type { NavShared } from "./shared.ts";

// 0.6.3 D: a project's 「AI 작업 산출물」 — files its AI made while working (plans, drafts, notes, hand-over files), apart
// from 「문서」. Folded at first, newest first or by the conversation that made them; its right-click menu clears them at
// once (off the list, or to the trash; all, chosen ones, or those older than N days) with one confirmation.

type Clear = { action: "unlisted" | "trash"; olderThanDays: number | null; ids: string[] | null; count: number };

const DAYS = [7, 30, 90] as const;

export function WorkFilesSection({ shared, work, ctx, match, onSort }: {
  shared: NavShared;
  work: Work;
  ctx: RowContext;
  match: (row: Row) => boolean;
  /** 「문서 정리…」 for this project (the app's dialog). */
  onSort?: () => void;
}) {
  const { state, nav, api } = shared;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const files = useMemo(() => workDocs(state, work.id, "work"), [state.artifacts, work.id]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => insideSections(state, work, undefined, files).docs.filter((row) => row.type === "doc"), [state.artifacts, state.sessions, work, files]);
  const shown = rows.filter(match);
  // Folded until the person opens it (what is kept is that it is open).
  const folded = !nav.sections?.workFilesOpen;
  const [menu, setMenu] = useState<MenuRequest | null>(null);
  const [byChat, setByChat] = useState(false);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [clear, setClear] = useState<Clear | null>(null);
  const older = (days: number | null) => files.filter((artifact) => days === null || artifact.updatedAt < Date.now() - days * 86_400_000);
  const ask = (action: Clear["action"], olderThanDays: number | null, ids: string[] | null) => {
    const count = ids ? ids.length : older(olderThanDays).length;
    if (!count) { shared.toast(olderThanDays ? `${olderThanDays}일 넘은 AI 작업 산출물이 없습니다.` : "정리할 AI 작업 산출물이 없습니다."); return; }
    setClear({ action, olderThanDays, ids, count });
  };
  const items = (): MenuEntry[] => [
    { kind: "item", label: "모두 목록에서 빼기", icon: "x", hint: "파일은 그대로", disabled: !files.length, disabledReason: "AI 작업 산출물이 없습니다.", onSelect: () => ask("unlisted", null, null) },
    { kind: "item", label: "모두 휴지통으로", icon: "trash", danger: true, disabled: !files.length, disabledReason: "AI 작업 산출물이 없습니다.", onSelect: () => ask("trash", null, null) },
    { kind: "submenu", label: "N일 넘은 것만…", icon: "clock", disabled: !files.length, items: DAYS.flatMap((days): MenuEntry[] => [
      { kind: "label", label: `${days}일 넘은 것 ${older(days).length}개` },
      { kind: "item", label: `${days}일 넘은 것 목록에서 빼기`, icon: "x", disabled: !older(days).length, onSelect: () => ask("unlisted", days, null) },
      { kind: "item", label: `${days}일 넘은 것 휴지통으로`, icon: "trash", danger: true, disabled: !older(days).length, onSelect: () => ask("trash", days, null) },
    ]) },
    { kind: "separator" },
    { kind: "item", label: picked ? "고르기 끝내기" : "여러 개 고르기", icon: "checkSquare", disabled: !files.length, onSelect: () => { setPicked(picked ? null : new Set()); if (folded) shared.saveNav({ sections: { ...nav.sections, workFilesOpen: true } }); } },
    { kind: "item", label: byChat ? "최신순으로 보기" : "만든 대화별로 보기", icon: byChat ? "clock" : "chat", onSelect: () => setByChat(!byChat) },
    ...(onSort ? [{ kind: "separator" as const }, { kind: "item" as const, label: "문서 정리…", icon: "sort" as const, onSelect: onSort }] : []),
  ];
  const openMenu = (x: number, y: number) => setMenu({ x, y, title: "AI 작업 산출물", items: items() });
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current ?? []);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const row = (entry: Row) => entry.type !== "doc" ? null : picked ? (
    <div key={entry.id} className="nav-pick-row">
      <input type="checkbox" aria-label={`${entry.artifact.name} 고르기`} checked={picked.has(entry.id)} onChange={() => toggle(entry.id)} />
      <TreeRow row={entry} ctx={ctx} />
    </div>
  ) : <TreeRow key={entry.id} row={entry} ctx={ctx} />;
  const groups = byChat ? groupByChat(shown, (id) => state.sessions[id ?? ""]?.purpose ?? null) : null;
  const ids = [...(picked ?? [])];
  // A project its AI made no work files in shows no empty section (its 문서 정리 is in the project's menu).
  if (!rows.length && !clear) return null;
  return (
    <>
      <InsideSection id="workFiles" label="AI 작업 산출물" count={rows.length} folded={folded}
        here={folded && rows.some((row) => row.id === shared.currentDocId || (row.type === "doc" && row.agents.some((agent) => agent.id === shared.visibleSessionId)))}
        lead={sectionLead(rows, shared.visibleSessionId)}
        onFold={() => shared.saveNav({ sections: { ...nav.sections, workFilesOpen: folded } })}
        addLabel="" onAdd={() => undefined} onMenu={openMenu}
        tools={<button type="button" className="icon-button small nav-inside-more" aria-label="AI 작업 산출물 메뉴" title="AI 작업 산출물: 모두 목록에서 빼기, 휴지통으로, 여러 개 고르기…" aria-haspopup="menu"
          onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); openMenu(box.left, box.bottom + 4); }}><Icon name="dots" size={14} /></button>}
        empty={rows.length ? "찾는 이름이 없습니다." : "AI가 일하며 만든 중간 파일이 여기 모입니다."}>
        {shown.length ? <>
          {groups ? groups.map((group) => (
            <div key={group.key} role="none">
              <div className="nav-group" role="presentation"><span>{group.label}</span><span className="nav-count">{group.rows.length}</span></div>
              {group.rows.map(row)}
            </div>
          )) : shown.map(row)}
          {picked ? (
            <div className="nav-pick-bar" role="toolbar" aria-label="고른 AI 작업 산출물">
              <span>{ids.length}개 고름</span>
              <button type="button" className="button small" disabled={!ids.length} onClick={() => void api.setShelf(ids, "docs").then(() => { shared.toast(`${ids.length}개를 문서로 올렸습니다.`); setPicked(null); }, (error: Error) => shared.toast(error.message))}>문서로 올리기</button>
              <button type="button" className="button small" disabled={!ids.length} onClick={() => ask("unlisted", null, ids)}>목록에서 빼기</button>
              <button type="button" className="button small danger" disabled={!ids.length} onClick={() => ask("trash", null, ids)}>휴지통으로</button>
              <button type="button" className="text-button" onClick={() => setPicked(null)}>취소</button>
            </div>
          ) : null}
        </> : null}
      </InsideSection>
      {menu ? <RowMenu request={menu} anchor={{ x: menu.x, y: menu.y }} onClose={() => setMenu(null)} /> : null}
      {clear ? (
        <ConfirmDialog title="AI 작업 산출물 정리" tone={clear.action === "trash" ? "danger" : "primary"}
          lines={[
            `${clear.olderThanDays ? `${clear.olderThanDays}일 넘은 ` : ""}AI 작업 산출물 ${clear.count}개를 ${clear.action === "trash" ? "휴지통으로 옮깁니다" : "목록에서 뺍니다"}.`,
            clear.action === "trash" ? "휴지통에서 되살릴 수 있습니다." : "파일은 그대로 있고, 보관함에서 되돌릴 수 있습니다.",
            "열려 있는 탭의 파일과 지금 AI가 쓰고 있는 파일은 건너뜁니다.",
          ]}
          confirmLabel={clear.action === "trash" ? "휴지통으로" : "목록에서 빼기"}
          onConfirm={async () => {
            const result = await api.clearWorkFiles({ workId: work.id, action: clear.action, olderThanDays: clear.olderThanDays, ids: clear.ids });
            const skipped = result.skipped.open + result.skipped.busy + result.skipped.refused;
            shared.toast(`${result.done}개를 ${clear.action === "trash" ? "휴지통으로 옮겼습니다" : "목록에서 뺐습니다"}.${skipped ? ` 건너뜀 ${skipped}개(열린 탭 ${result.skipped.open} · 작업 중 ${result.skipped.busy} · 할 수 없음 ${result.skipped.refused}).` : ""}`);
            setPicked(null);
          }}
          onClose={() => setClear(null)} />
      ) : null}
    </>
  );
}

/** Rows grouped by the conversation that made each file (its name), the groups newest first as the rows are. */
export function groupByChat(rows: Row[], purpose: (sessionId: string | null | undefined) => string | null): { key: string; label: string; rows: Row[] }[] {
  const groups = new Map<string, { key: string; label: string; rows: Row[] }>();
  for (const row of rows) {
    if (row.type !== "doc") continue;
    const id = row.artifact.shelf?.sessionId ?? null;
    const key = id ?? "none";
    const group = groups.get(key) ?? { key, label: purpose(id) ?? "대화 없음", rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}
