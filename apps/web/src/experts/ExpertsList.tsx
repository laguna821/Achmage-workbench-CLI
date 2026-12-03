import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { EXPERT_STARTERS, EXPERT_STARTER_LABEL, type AgentProfile, type Expert, type ExpertStarter, type ExpertView, type Session, type Work } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { expertRowState, ROW_STATES } from "../row-state.ts";
import { Icon } from "../components/Icon.tsx";
import { StateMark } from "../components/StateMark.tsx";
import { restoreSurfaceFocus } from "../components/controls/menu-navigation.ts";
import { errorLine } from "../team/team-api.ts";
import { expertsApi } from "./experts-api.ts";
import { OffersSwitch } from "./OffersSwitch.tsx";
import { ReceiveKeys } from "../handon/Receive.tsx";
import { expertWorking, needsOf } from "./expert-words.ts";
import { expertsVersion, forgetExpertReads, useExperts } from "./use-experts.ts";
import "./experts.css";

// 전문가 in the list column (plan § 8.3, the owner's variant A): a section of the top level, with 메신저, above the
// projects — each expert ONE row: its name, ONE state word (row-state.ts `expertRowState`) and how many things wait for
// the person (memory candidates + open cases + proposals). `+` → 전문가 만들기: a small sheet (describe it in a
// sentence, or pick one of six starters, or 「기존 역할을 전문가로 올리기」).
//
// ONE component; where it is mounted is the only difference (`mount`): "column" (variant A: a section in the list
// column) or "rail" (variant B: the whole list behind a rail key, its own head). Variant B is not wired: to switch,
// mount <ExpertsList mount="rail" …/> as the level a rail key opens (one rail entry + one level), nothing else changes.

export type ExpertsListProps = {
  api: Api | null;
  state: State;
  mount: "column" | "rail";
  /** The expert's place is the current project (its row is the current one). */
  currentWorkId: string | null;
  /** Its row: into its place (the list) and its page (the centre). */
  onOpen: (work: Work) => void;
  onOpenSession: (session: Session) => void;
  /** 전문가 만들기 (entrance A); absent where it cannot be started (a paired phone). */
  onStart?: (input: { description?: string; starter?: ExpertStarter | null }) => void;
  /** Arrow keys and the rest of the list's keys (the column's walker). */
  onKey?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  toast?: (message: string) => void;
};

export function ExpertsList({ api, state, mount, currentWorkId, onOpen, onOpenSession, onStart, onKey, toast }: ExpertsListProps) {
  const { data, status, error, reload } = useExperts(api, expertsVersion(state.pkm));
  const [sheet, setSheet] = useState(false);
  const [more, setMore] = useState(false);
  if (status === "off" || (!data && status === "loading")) return null;
  const rows = data?.rows ?? [];
  const live = rows.filter((row) => row.expert.state !== "retired");
  const retired = rows.filter((row) => row.expert.state === "retired");
  const creating = data?.creating ?? [];
  const phone = Boolean(api?.isRemote);
  const open = (expert: Expert) => { const work = state.works[expert.homeWorkId]; if (work) onOpen(work); };
  const key = (event: ReactKeyboardEvent<HTMLElement>, act: () => void) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(); return; }
    onKey?.(event);
  };
  const head = (
    <div className={mount === "column" ? "nav-folders-head experts-head" : "nav-head experts-head"}>
      {mount === "column" ? <span className="nav-folders-title">전문가</span> : <h2 className="nav-title">전문가</h2>}
      {onStart && !phone ? (
        <>
          <button type="button" className="icon-button small experts-more" aria-label="전문가 메뉴" aria-expanded={more} title="전문가 메뉴" data-experts-more="" onClick={() => setMore(!more)}><Icon name="dots" size={14} /></button>
          <button type="button" className="icon-button small nav-folders-add" aria-label="전문가 만들기" title="전문가 만들기" data-experts-add="" onClick={() => setSheet(true)}><Icon name="plus" size={14} /></button>
        </>
      ) : null}
    </div>
  );
  return (
    <div className={`experts-list experts-${mount}`} data-experts-list={mount}>
      {head}
      {more && api ? <div className="experts-more-panel" role="group" aria-label="전문가 메뉴"><OffersSwitch api={api} compact /><ReceiveKeys api={api} onOpenWork={(workId) => { const work = state.works[workId]; if (work) onOpen(work); }} onToast={toast} /></div> : null}
      <div className="side-tree nav-tree" role="tree" aria-label="전문가">
        {live.map((row) => {
          const facts = { needs: needsOf(row), working: expertWorking(row.expert, state.sessions) };
          const mark = expertRowState(row.expert, facts);
          const here = row.expert.homeWorkId === currentWorkId;
          const parts = [row.candidates ? `기억 후보 ${row.candidates}` : "", row.cases.length ? `사안 ${row.cases.length}` : "", row.proposals ? `제안 ${row.proposals}` : ""].filter(Boolean).join(", ");
          return (
            <div key={row.expert.id} role="treeitem" tabIndex={-1} data-list-row="" data-row-id={row.expert.homeWorkId} data-expert-row={row.expert.id} data-state-word={mark.word}
              className={`side-row expert-row${here ? " current" : ""}`} aria-current={here ? "true" : undefined}
              aria-label={`${row.expert.name}, ${mark.word}${facts.needs ? `, 기다리는 것 ${facts.needs}개` : ""}`}
              title={`${row.expert.name}: ${mark.word}${parts ? `\n${parts}` : ""}`}
              onClick={() => open(row.expert)} onKeyDown={(event) => key(event, () => open(row.expert))}>
              <StateMark state={mark} size={15} className="side-row-icon" />
              <span className="side-row-label">{row.expert.name}</span>
              <span className="side-row-trail">
                <span className={`row-state tone-${mark.tone} expert-row-word`}>{mark.word}</span>
                {facts.needs ? <span className="nav-pill" aria-hidden>{facts.needs}</span> : null}
              </span>
            </div>
          );
        })}
        {creating.map((proposal) => {
          const session = proposal.creatorSessionId ? state.sessions[proposal.creatorSessionId] : undefined;
          if (!session || session.archivedAt) return null;
          return (
            <div key={proposal.id} role="treeitem" tabIndex={-1} data-list-row="" data-row-id={`creator:${proposal.id}`} data-expert-creator={proposal.id} className="side-row expert-row expert-creating"
              title="전문가를 만드는 대화(전문가 계획이 옆에 보입니다)" onClick={() => onOpenSession(session)} onKeyDown={(event) => key(event, () => onOpenSession(session))}>
              <StateMark state={session.status === "running" || session.status === "starting" ? ROW_STATES.running : ROW_STATES.queued} size={15} className="side-row-icon" />
              <span className="side-row-label">{proposal.title || "새 전문가"}</span>
              <span className="side-row-trail"><span className="row-state">만드는 중{proposal.revisions ? ` · ${proposal.revisions}판` : ""}</span></span>
            </div>
          );
        })}
        {!live.length && !creating.length ? (
          <div className="nav-inside-empty experts-empty">
            {status === "error" ? <>{error} <button type="button" className="link small" onClick={reload}>다시 읽기</button></> : phone ? "아직 전문가가 없습니다." : "오래 맡길 일을 전문가에게 맡깁니다."}
            {!phone && onStart && status !== "error" ? <> <button type="button" className="link small" onClick={() => setSheet(true)}>전문가 만들기</button></> : null}
          </div>
        ) : null}
        {retired.length ? (
          <details className="experts-retired">
            <summary className="side-row">퇴역한 전문가 <span className="nav-count">{retired.length}</span></summary>
            {retired.map((row) => (
              <div key={row.expert.id} role="treeitem" tabIndex={-1} data-list-row="" data-expert-row={row.expert.id} className="side-row expert-row retired" onClick={() => open(row.expert)} onKeyDown={(event) => key(event, () => open(row.expert))}>
                <StateMark state={expertRowState(row.expert, { needs: 0, working: false })} size={15} className="side-row-icon" />
                <span className="side-row-label">{row.expert.name}</span>
                <span className="side-row-trail"><span className="row-state">퇴역</span></span>
              </div>
            ))}
          </details>
        ) : null}
      </div>
      {sheet && api && onStart ? (
        <ExpertStartSheet api={api} onClose={() => setSheet(false)}
          onStart={(input) => { setSheet(false); onStart(input); }}
          onPromoted={(view) => { setSheet(false); forgetExpertReads(); reload(); toast?.(`「${view.expert.name}」 전문가를 만들었습니다. 역할은 그대로 있습니다.`); const work = state.works[view.expert.homeWorkId]; if (work) onOpen(work); }} />
      ) : null}
    </div>
  );
}

/**
 * 전문가 만들기: describe it in a sentence, or pick a starter (a pre-filled plan the interview then corrects), or turn an
 * ordinary role into an expert (its text becomes the role note; the role stays as it was). Roles an expert owns are
 * marked and not offered again.
 */
export function ExpertStartSheet({ api, onClose, onStart, onPromoted }: {
  api: Api;
  onClose: () => void;
  onStart: (input: { description?: string; starter?: ExpertStarter | null }) => void;
  onPromoted: (view: ExpertView) => void;
}) {
  const [text, setText] = useState("");
  const [roles, setRoles] = useState<{ profiles: AgentProfile[]; owners: Map<string, string> } | null>(null);
  const [showRoles, setShowRoles] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const opener = useRef<Element | null>(typeof document === "undefined" ? null : document.activeElement);
  useLayoutEffect(() => () => restoreSurfaceFocus(opener.current, null), []);
  useEffect(() => {
    if (!showRoles || roles) return;
    const calls = expertsApi(api);
    void Promise.all([calls.profiles(), calls.list().catch(() => [] as Expert[])]).then(([profiles, experts]) => {
      setRoles({ profiles: profiles.filter((profile) => !profile.teamId), owners: new Map(experts.filter((expert) => expert.state !== "retired").map((expert) => [expert.profileId, expert.name])) });
    }, (reason) => setLine(errorLine(reason, "역할 목록을 읽지 못했습니다.")));
  }, [api, showRoles, roles]);
  const promote = (profile: AgentProfile) => {
    setBusy(profile.id); setLine(null);
    void expertsApi(api).promote(profile.id).then(onPromoted, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog experts-sheet" role="dialog" aria-modal="true" aria-label="전문가 만들기">
        <h2>전문가 만들기</h2>
        <p className="experts-sheet-lead">프로젝트가 끝나도 남아 오래 맡을 담당자입니다. 크리에이터가 먼저 읽고, 정할 것만 묻고, 계획을 옆에 보여 줍니다. 승인해야 만들어집니다.</p>
        <form onSubmit={(event) => { event.preventDefault(); onStart({ description: text.trim() }); }}>
          <label className="experts-sheet-label" htmlFor="expert-describe">한 문장으로 설명하기</label>
          <textarea id="expert-describe" className="team-answer-field" rows={2} value={text} maxLength={2000} autoFocus
            placeholder="예: MFT 관련 새 논문을 따라가고 먼저 읽을 것을 알려 줘" onChange={(event) => setText(event.target.value)} />
          <div className="experts-sheet-keys"><button type="submit" className="button primary" disabled={!text.trim()}>이 설명으로 시작</button></div>
        </form>
        <p className="experts-sheet-label">또는 견본에서 시작하기</p>
        <div className="experts-starters" role="group" aria-label="견본">
          {EXPERT_STARTERS.map((starter) => (
            <button key={starter} type="button" className="button" data-starter={starter} onClick={() => onStart({ starter, description: text.trim() || undefined })}>{EXPERT_STARTER_LABEL[starter]}</button>
          ))}
        </div>
        <button type="button" className="text-button small" aria-expanded={showRoles} onClick={() => setShowRoles(!showRoles)}>기존 역할을 전문가로 올리기</button>
        {showRoles ? (
          <ul className="experts-roles">
            {!roles ? <li className="team-muted">역할을 읽는 중입니다.</li> : !roles.profiles.length ? <li className="team-muted">저장한 역할이 없습니다.</li> : roles.profiles.map((profile) => {
              const owner = roles.owners.get(profile.id);
              return (
                <li key={profile.id}>
                  <span>{profile.name}</span>
                  {owner ? <span className="team-badge" title="전문가와 함께 가는 역할입니다">전문가 「{owner}」의 역할</span>
                    : <button type="button" className="button small" disabled={Boolean(busy)} aria-busy={busy === profile.id || undefined} onClick={() => promote(profile)}>{busy === profile.id ? "올리는 중…" : "전문가로 올리기"}</button>}
                </li>
              );
            })}
          </ul>
        ) : null}
        {line ? <p role="alert" className="team-line">{line}</p> : null}
        <div className="nav-dialog-foot"><button type="button" className="button" onClick={onClose}>닫기</button></div>
      </div>
    </div>
  );
}
