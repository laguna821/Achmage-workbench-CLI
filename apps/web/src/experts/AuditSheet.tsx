import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PermissionRequest, PolicyAuditRow } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { restoreSurfaceFocus } from "../components/controls/menu-navigation.ts";
import { errorLine } from "../team/team-api.ts";
import { when } from "../team/team-words.ts";
import { expertsApi } from "./experts-api.ts";
import "./experts.css";

// 기록 (plan F2): what the approval broker let through, held, refused — and what a person answered — under one or more
// grants (a team's, an expert's missions'). Read-only, newest first, paged ("더 보기"), filtered by decision and by who
// asked. Plain words only: who (팀원 / 전문가 / 임무 / 사람), what (its kind and target), the decision, the rule, when —
// never an id or a hash; the gateway has already scrubbed credentials from every line.

type Row = PolicyAuditRow;
const PAGE = 50;

const KIND_WORD: Record<PermissionRequest["kind"], string> = { command: "명령 실행", edit: "파일 고치기", read: "파일 읽기", fetch: "웹에서 가져오기", mcp: "연결 도구", other: "그 밖의 일" };

/** The decision in a person's words (a person's answer to a held request is its own decision). */
export function decisionWords(row: Pick<Row, "decision" | "rule">): { word: string; key: "allow" | "hold" | "deny" | "person" } {
  if (row.rule?.startsWith("person:")) {
    const choice = row.rule.slice(7);
    return { word: choice === "once" ? "사람이 이번만 허용" : choice === "add" ? "사람이 범위에 추가" : "사람이 거절", key: "person" };
  }
  if (row.decision === "allow") return { word: "허용", key: "allow" };
  if (row.decision === "hold") return { word: "보류(사람 기다림)", key: "hold" };
  if (row.decision === "deny") return { word: "거절", key: "deny" };
  return { word: "사람에게 물음", key: "person" };
}

/** Which rule decided, in words (no rule ids). */
export function ruleWords(rule: string | null): string {
  if (!rule) return "—";
  if (rule.startsWith("person:")) return "사람의 답";
  if (rule.startsWith("deny:")) return `고정 금지 목록(${({ vault: "볼트", gateway: "Workbench 자료", expert: "전문가의 역할 노트 · 기억", credential: "비밀 보관함", destructive: "되돌릴 수 없는 명령", engine: "엔진 로그인" } as Record<string, string>)[rule.slice(5).split(/[.:]/)[0]!] ?? "막아 둔 곳"})`;
  if (rule.startsWith("grant:")) return "허락 범위가 멈춤 · 끝남";
  if (rule === "once") return "사람이 이번만 허용한 것";
  if (rule.startsWith("commands:")) return "허락 범위의 명령";
  if (rule.startsWith("tools:")) return "허락 범위의 도구";
  if (rule.startsWith("mcp:")) return "허락 범위의 연결 도구";
  if (rule.startsWith("network")) return "허락 범위의 인터넷";
  if (/^(files|paths|read|edit|project|anywhere)/.test(rule)) return "허락 범위의 파일";
  if (rule.startsWith("effect:")) return "바깥으로 보내는 일";
  if (rule === "engine") return "허락 범위에 없는 엔진";
  if (/outside|hold|scope/.test(rule)) return "허락 범위 밖";
  if (/unattended/.test(rule)) return "아무도 없어 정하지 못함";
  if (/budget/.test(rule)) return "한도";
  if (/read/.test(rule)) return "둘러보기(읽기만)";
  if (/effect/.test(rule)) return "바깥으로 보내는 일";
  return "규칙";
}

/** Who asked: the team member (its role), the expert or its mission, or the person. */
export function whoWords(row: Pick<Row, "actor" | "sessionId">, state: State): string {
  const session = state.sessions[row.sessionId];
  const actor = row.actor;
  if (actor?.kind === "person") return "사람";
  if (actor?.kind === "team" || session?.teamMember) return `팀원 「${session?.purpose ?? "팀원"}」`;
  if (actor?.kind === "expert" || session?.expert) {
    const work = session ? state.works[session.workId] : undefined;
    const expert = work?.expertHome ? work.title : Object.values(state.works).find((entry) => entry.expertHome?.expertId === (actor?.kind === "expert" ? actor.expertId : session?.expert?.expertId))?.title ?? "전문가";
    return (actor?.kind === "expert" && actor.missionId) || session?.purpose.startsWith("임무") ? `임무 · 전문가 「${expert}」` : `전문가 「${expert}」`;
  }
  return session ? `대화 「${session.purpose}」` : "대화";
}

export function whatWords(request: PermissionRequest): string {
  const first = request.targets[0];
  if (!first) return `${KIND_WORD[request.kind]}: ${request.title}`;
  // A file by its last two names; a command, an address or a tool as it was asked (bounded).
  const target = request.kind === "edit" || request.kind === "read" ? first.split(/[\\/]/).filter(Boolean).slice(-2).join("/") : first;
  return `${KIND_WORD[request.kind]} — ${target.slice(0, 160)}${request.targets.length > 1 ? ` 외 ${request.targets.length - 1}개` : ""}`;
}

export function AuditSheet({ api, state, title, grantIds, onClose }: { api: Api; state: State; title: string; grantIds: string[]; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [decision, setDecision] = useState<"all" | "allow" | "hold" | "deny" | "person">("all");
  const [who, setWho] = useState<string>("all");
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  useLayoutEffect(() => () => restoreSurfaceFocus(opener.current, null), []);
  const load = (before: Map<string, number> | null) => {
    setBusy(true); setLine(null);
    void Promise.all(grantIds.map((grantId) => expertsApi(api).audit({ grantId, limit: PAGE, before: before?.get(grantId) ?? null }).then((answer) => answer.rows.map((row) => ({ ...row, grantId: row.grantId ?? grantId })))))
      .then((pages) => {
        setMore(pages.some((page) => page.length >= PAGE));
        setRows((current) => [...(before ? current ?? [] : []), ...pages.flat()].sort((a, b) => b.at - a.at || b.id - a.id));
      }, (reason) => setLine(errorLine(reason, "기록을 읽지 못했습니다.")))
      .finally(() => setBusy(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(null); }, [grantIds.join(",")]);
  const shown = useMemo(() => (rows ?? []).filter((row) => (decision === "all" || decisionWords(row).key === decision) && (who === "all" || whoWords(row, state) === who)), [rows, decision, who, state]);
  const people = useMemo(() => [...new Set((rows ?? []).map((row) => whoWords(row, state)))], [rows, state]);
  const older = () => {
    const before = new Map<string, number>();
    for (const row of rows ?? []) if (row.grantId) before.set(row.grantId, Math.min(before.get(row.grantId) ?? Number.MAX_SAFE_INTEGER, row.id));
    load(before);
  };
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog audit-sheet" role="dialog" aria-modal="true" aria-label={`기록 · ${title}`} data-audit="">
        <h2>기록 · {title}</h2>
        <p className="experts-sheet-lead">허락 범위가 허용하거나 막은 일, 사람이 답한 일입니다. 읽기만 합니다. 비밀 값은 가려 두었습니다.</p>
        <div className="audit-filters">
          <label>결정 <select className="pn-input" value={decision} aria-label="결정으로 거르기" onChange={(event) => setDecision(event.target.value as typeof decision)}>
            <option value="all">모두</option><option value="allow">허용</option><option value="hold">보류</option><option value="deny">거절</option><option value="person">사람의 답</option>
          </select></label>
          <label>누가 <select className="pn-input" value={who} aria-label="누가 했는지로 거르기" onChange={(event) => setWho(event.target.value)}>
            <option value="all">모두</option>{people.map((name) => <option key={name} value={name}>{name}</option>)}
          </select></label>
          <span className="team-muted">{rows ? `${shown.length}줄` : ""}</span>
        </div>
        <div className="audit-scroll">
          {!rows ? <p className="team-quiet-line" role="status">{line ?? "기록을 읽는 중입니다."}</p> : !shown.length ? <p className="team-quiet-line">{rows.length ? "고른 조건에 맞는 기록이 없습니다." : "아직 기록이 없습니다. 허락 범위 안에서 한 일과 막은 일이 여기에 쌓입니다."}</p> : (
            <table className="audit-table">
              <thead><tr><th scope="col">때</th><th scope="col">누가</th><th scope="col">무엇</th><th scope="col">결정</th><th scope="col">어느 규칙</th></tr></thead>
              <tbody>{shown.map((row) => (
                <tr key={`${row.grantId}:${row.id}`} data-audit-decision={decisionWords(row).key}>
                  <td className="audit-when">{when(row.at)}</td>
                  <td>{whoWords(row, state)}</td>
                  <td>{whatWords(row.request)}</td>
                  <td>{decisionWords(row).word}</td>
                  <td>{ruleWords(row.rule)}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
        {line && rows ? <p className="team-line" role="alert">{line}</p> : null}
        <div className="nav-dialog-foot">
          {more ? <button type="button" className="button" disabled={busy} onClick={older}>{busy ? "읽는 중…" : "더 보기"}</button> : null}
          <button type="button" className="button" onClick={onClose} autoFocus>닫기</button>
        </div>
      </div>
    </div>
  );
}
