import { useEffect, useRef, useState } from "react";
import { usePhoneCommand } from "../phone/phone-command.ts";

/** Review F3: a phone that does not hold every project reads the role note only. */
export const ROLE_NOT_HERE = "이 전문가는 이 휴대폰에 없는 프로젝트에서도 일합니다. 역할 노트는 PC에서 고쳐 주세요.";
import { PROVIDER_LABEL, type AgentProfile, type FolderWatchState, type MissionLimits, type ApprovalGrant, type Case, type CaseView, type EvidenceRef, type Expert, type ExpertView, type MemoryCandidate, type MemoryChange, type MissionView, type ProposalSummary, type Session, type Watch, type Work } from "@workbench/contracts";
import { ApiRequestError, type Api } from "../api.ts";
import type { State } from "../state.ts";
import { caseRowState, expertRowState, grantRowState, missionRowState, missionRunRowState, stepRowState } from "../row-state.ts";
import { ConfirmDialog } from "../components/ConfirmDialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { StateMark, StateWord } from "../components/StateMark.tsx";
import { NoteTitle } from "../components/note/NoteTitle.tsx";
import { SectionLabel } from "../components/ui/SectionLabel.tsx";
import { errorLine, teamApi } from "../team/team-api.ts";
import { GRANT_STATE_WORD, grantLines, outsideWarning, when } from "../team/team-words.ts";
import { expertsApi, missingRoute } from "./experts-api.ts";
import { OfferCard, caseProposals } from "./OfferCard.tsx";
import { AskBlock } from "../ask/Ask.tsx";
import { ReviveLook } from "../ask/Revive.tsx";
import { AuditSheet } from "./AuditSheet.tsx";
import { ExpertTalk } from "../talk/ExpertTalk.tsx";
import { ExpertTables } from "../table/ExpertTables.tsx";
import { TablePage } from "../table/TablePage.tsx";
import { AUTONOMY_WORD, IMPACT_WORD, MIN_IMPACT_WORD, PAUSE_STAYS, PC_ONLY, RETIRE_STAYS, candidateSource, expertWorking, sourceWords, wakeLine, watchWords } from "./expert-words.ts";
import { expertsVersion, forgetExpertReads, useExpertPage, type ExpertPageData } from "./use-experts.ts";
import "../styles/project.css";
import "../team/team.css";
import "./experts.css";

// The expert's page (plan § 2.2, the prototype's 06-전문가화면): a management surface — rich but tidy. Opened by the
// expert's row (its place's project view). Head: name, engine, ONE state word, 책상 대화 열기, 일시 멈춤 / 퇴역 / 다시 부르기
// (the confirm says what stays). Then: 역할 노트 (the person's file), 기억 and 기억 후보, 이야깃거리 (0.5.8), 상시 임무, 사안, 제안, 참여 프로젝트,
// 허락 범위. Everything from the routes; every action the person's. A paired phone reads, takes / drops a candidate and
// snoozes / dismisses a case (one tap each); the rest says once that it is done at the PC.

export type ExpertPageProps = {
  api: Api;
  state: State;
  work: Work;
  onOpenSession: (session: Session, itemId?: string) => void;
  onOpenDocument: (artifactId: string) => void;
  onOpenProject: (work: Work) => void;
  /** 상시 임무 더하기 through the creator (entrance A, a mission more for this expert). */
  onAddMission?: (expert: Expert) => void;
  /** 0.6.4 E1: the PC's folder and file choosers (the desktop app's own, as the composer's); absent: a path is typed. */
  pickFolder?: ((title: string) => Promise<string | null>) | null;
  pickFile?: ((title: string) => Promise<string | null>) | null;
  onToast?: (text: string) => void;
};

/** Whether this gateway has 「프로젝트로」 through a proposal (another unit's route): probed once, without side effects. */
let proposeProbe: Promise<boolean> | null = null;
export function proposeRouteExists(api: Api): Promise<boolean> {
  if (api.isRemote || typeof (api as Partial<Api>).request !== "function") return Promise.resolve(false);
  proposeProbe ??= expertsApi(api).propose("__probe__").then(() => true, (error: unknown) => !(error instanceof ApiRequestError && missingRoute(error)) && !(error instanceof ApiRequestError && error.status >= 500));
  return proposeProbe;
}
/** Tests: probe again. */
export const forgetProposeProbe = () => { proposeProbe = null; };

export function ExpertPage({ api, state, work, onOpenSession, onOpenDocument, onOpenProject, onAddMission, onToast, pickFolder = null, pickFile = null }: ExpertPageProps) {
  const expertId = work.expertHome?.expertId ?? null;
  const { data, status, error, reload } = useExpertPage(api, expertId, expertsVersion(state.pkm));
  const phone = api.isRemote;
  if (!expertId) return null;
  if (!data) {
    return (
      <main className="project-view expert-page" data-screen="expert">
        <div className="pn-scroll"><div className="pn-column">
          <p className="team-quiet-line" role="status">{status === "error" ? <>{error} <button type="button" className="link small" onClick={reload}>다시 읽기</button></> : status === "off" ? "이 게이트웨이에는 전문가 기능이 없습니다." : "전문가를 읽는 중입니다."}</p>
        </div></div>
      </main>
    );
  }
  const after = () => { forgetExpertReads(); reload(); };
  return <ExpertPageBody api={api} state={state} data={data} phone={phone} onChanged={after} onOpenSession={onOpenSession} onOpenDocument={onOpenDocument} onOpenProject={onOpenProject} onAddMission={onAddMission} onToast={onToast} pickFolder={pickFolder} pickFile={pickFile} />;
}

function ExpertPageBody({ api, state, data, phone, onChanged, onOpenSession, onOpenDocument, onOpenProject, onAddMission, onToast, pickFolder, pickFile }: {
  api: Api; state: State; data: ExpertPageData; phone: boolean; onChanged: () => void;
  onOpenSession: (session: Session, itemId?: string) => void; onOpenDocument: (artifactId: string) => void; onOpenProject: (work: Work) => void;
  onAddMission?: (expert: Expert) => void; onToast?: (text: string) => void;
  pickFolder: ((title: string) => Promise<string | null>) | null; pickFile: ((title: string) => Promise<string | null>) | null;
}) {
  const { view } = data;
  const expert = view.expert;
  const calls = expertsApi(api);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState<"pause" | "retire" | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = view.candidates.filter((candidate) => candidate.state === "offered");
  const openCases = data.cases.filter((entry) => entry.state === "open" || entry.state === "offered");
  const mark = expertRowState(expert, { needs: waiting.length + openCases.length + data.proposals.filter((proposal) => ["draft", "offered", "interviewing"].includes(proposal.state)).length, working: expertWorking(expert, state.sessions) });
  const lentWorks = new Set(data.lent.map((entry) => entry.team.workId));
  const projects = [...new Set([...expert.projects, ...data.missions.flatMap((entry) => entry.mission.projects ?? [])])].filter((id) => !lentWorks.has(id)).map((id) => state.works[id]).filter((entry): entry is Work => Boolean(entry));
  const run = (key: string, action: () => Promise<unknown>, said?: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { if (said) onToast?.(said); onChanged(); }, (reason) => { setLine(errorLine(reason)); onChanged(); }).finally(() => setBusy(null));
  };
  const openDesk = () => run("desk", () => calls.desk(expert.id).then((answer) => onOpenSession(answer.session)));
  const names = { session: (id: string) => state.sessions[id] ?? null, document: (id: string) => state.artifacts[id]?.name ?? null };
  const openEvidence = (ref: EvidenceRef) => {
    if (ref.kind === "item" && state.sessions[ref.sessionId]) onOpenSession(state.sessions[ref.sessionId]!, ref.itemId);
    else if (ref.kind === "document" && state.artifacts[ref.artifactId]) onOpenDocument(ref.artifactId);
  };
  const [profile, setProfile] = useState<AgentProfile | null>(null);
  const [tableId, setTableId] = useState<string | null>(null);
  useEffect(() => { let live = true; void calls.profiles().then((list) => { if (live) setProfile(list.find((entry) => entry.id === expert.profileId) ?? null); }, () => undefined); return () => { live = false; }; }, [expert.profileId, expert.revision]); // eslint-disable-line react-hooks/exhaustive-deps
  // 0.5.8 54a: a 원탁 opened from this page is the page (「전문가로 돌아가기」 comes back).
  if (tableId) return <TablePage api={api} state={state} roomId={tableId} onClose={() => setTableId(null)} onOpenSession={onOpenSession} />;
  return (
    <main className="project-view expert-page" data-screen="expert" data-expert-id={expert.id} data-state-word={mark.word}>
      <div className="pn-scroll">
        <div className="pn-column">
          <header className="pn-head expert-head">
            <NoteTitle icon="bulb" title={expert.name} hook="expert-title"
              tools={
                <>
                  <StateWord state={mark} className="expert-state" />
                  {expert.state !== "retired" ? <button type="button" className="button primary" disabled={phone || Boolean(busy)} title={phone ? PC_ONLY : "책상 대화: 이 전문가와 이어서 이야기하는 대화"} onClick={openDesk}>{busy === "desk" ? "여는 중…" : "책상 대화 열기"}</button> : null}
                  {!phone && expert.state === "active" ? <button type="button" className="button" disabled={Boolean(busy)} onClick={() => setConfirm("pause")}>일시 멈춤</button> : null}
                  {!phone && expert.state !== "active" ? <button type="button" className="button" disabled={Boolean(busy)} onClick={() => run("restore", () => calls.state(expert.id, "restore", expert.revision), expert.state === "retired" ? "다시 불렀습니다. 꺼진 예약은 상시 임무에서 직접 켭니다." : "다시 켰습니다.")}>{expert.state === "retired" ? "다시 부르기" : "다시 켜기"}</button> : null}
                  {!phone && expert.state === "retired" && <button className="text-button danger" onClick={() => setDeleting(true)}>전문가 삭제…</button>}
                  {deleting && <ConfirmDialog title={"「" + expert.name + "」 전문가를 삭제할까요?"} lines={[
                    "전용 대화 " + Object.values(state.sessions).filter(s => s.workId === expert.homeWorkId).length + "개와 임무, Workbench 기억 " + view.memory.lines.length + "줄 및 판 기록을 삭제합니다.",
                    "다른 프로젝트에 연결된 대화 " + Object.values(state.sessions).filter(s => s.expert?.expertId === expert.id && s.workId !== expert.homeWorkId).length + "개의 전문가 연결을 해제합니다. 프로젝트 결과물과 역할 노트는 보존됩니다."
                  ]} confirmLabel="연결 해제하고 삭제" onConfirm={() => calls.remove(expert.id, expert.revision).then(() => { onToast?.("전문가를 삭제했습니다."); onChanged(); })} onClose={() => setDeleting(false)} />}
                  {!phone && expert.state !== "retired" ? <button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => setConfirm("retire")}>퇴역</button> : null}
                </>
              } />
            <p className="expert-sub" data-expert-engine="">{profile?.provider ? PROVIDER_LABEL[profile.provider] : "기본 엔진"}{profile?.model ? ` · ${profile.model}` : ""} · 역할 노트 {view.role.revision}판 · 기억 {view.memory.lines.length}줄 · 스킬 {expert.skills.length ? expert.skills.join(", ") : "없음"}</p>
            {/* 0.5.8 54b: 이 일에 대해 묻기 (this expert's record) and 되살리기 (one old note, asked for). */}
            <AskBlock api={api} state={state} about={{ kind: "expert", expertId: expert.id }} phone={phone} onOpenSession={onOpenSession} />
            {expert.state !== "retired" ? <ReviveLook api={api} expertId={expert.id} phone={phone} /> : null}
            {phone ? <p className="expert-pc-note" role="note">이 화면에서는 읽기, 기억 후보 반영 · 버림, 사안 나중에 · 넘기기만 합니다. 나머지는 PC에서 합니다.</p> : null}
            {line ? <p className="team-line" role="alert">{line}</p> : null}
          </header>
          <div className="expert-stats" role="list" aria-label="요약">
            <Figure label="상태" value={mark.word} />
            <Figure label="상시 임무" value={String(data.missions.filter((entry) => entry.mission.state !== "ended").length)} />
            <Figure label="기억 후보" value={String(waiting.length)} attention={waiting.length > 0} />
            <Figure label="사안" value={String(openCases.length)} attention={openCases.length > 0} />
            <Figure label="참여 프로젝트" value={String(projects.length)} />
          </div>
          <div className="expert-grid">
            <RoleNote api={api} view={view} phone={phone} onChanged={onChanged} />
            <Memory api={api} view={view} phone={phone} names={names} onEvidence={openEvidence} onChanged={onChanged} onToast={onToast} />
          </div>
          {/* 0.6.4 E1: 참고 자료 — folders and files the person points it at (read only; its conversations are told them). */}
          <References api={api} expert={expert} phone={phone} pickFolder={pickFolder} pickFile={pickFile} onChanged={onChanged} onToast={onToast} />
          {/* 0.5.8 52b: 이야깃거리 — the topics it brought, 커피챗, how often it speaks first, past talks and their kept notes. */}
          <ExpertTalk api={api} state={state} expert={expert} phone={phone} deviceTalks={view.deviceEdits === true} onOpenSession={onOpenSession}
            onOpenNote={(path) => api.openFile(expert.homeWorkId, path).then((artifact) => artifact.id)} onOpenDocument={onOpenDocument} />
          {/* 0.5.8 54a: 원탁 — 「원탁 열기」 and the rooms this expert sat at. */}
          <ExpertTables api={api} state={state} expert={expert} phone={phone} onOpenRoom={setTableId} />
          <Missions api={api} state={state} expert={expert} missions={data.missions} phone={phone} onChanged={onChanged} onOpenSession={onOpenSession} onAdd={onAddMission} onToast={onToast} pickFolder={pickFolder} />
          <Cases api={api} state={state} cases={data.cases} phone={phone} onChanged={onChanged} onOpenProject={onOpenProject} onOpenSession={onOpenSession} onToast={onToast} />
          {data.proposals.length ? (
            <section className="expert-section" aria-label="제안">
              <SectionLabel count={data.proposals.length}>제안</SectionLabel>
              {caseProposals(data.proposals).map((proposal) => <OfferCard key={proposal.id} api={api} state={state} summary={proposal} finder={expert.name} onOpenSession={onOpenSession} onChanged={onChanged} />)}
              <ul className="expert-rows">{data.proposals.filter((proposal) => !caseProposals(data.proposals).includes(proposal)).map((proposal) => <ProposalLine key={proposal.id} proposal={proposal} state={state} onOpenSession={onOpenSession} />)}</ul>
            </section>
          ) : null}
          <section className="expert-section" aria-label="참여 프로젝트">
            <SectionLabel count={projects.length + data.lent.length}>참여 프로젝트</SectionLabel>
            {data.lent.length ? (
              <ul className="expert-rows" aria-label="빌려 간 팀">{data.lent.map((entry) => {
                const project = state.works[entry.team.workId];
                const mark = stepRowState(entry.state);
                return (
                  <li key={entry.team.id} data-lent-team={entry.team.id}>
                    {project ? <button type="button" className="link" onClick={() => onOpenProject(project)}><Icon name="project" size={14} /> {project.title}</button> : "찾지 못한 프로젝트"}
                    <span className="team-muted"> · 프로젝트 팀의 팀원 「{entry.member}」{entry.team.state === "disbanded" ? " · 팀 해산함" : ""}</span>
                    {mark ? <> · <StateWord state={mark} /></> : <span className="team-muted"> · 아직 단계 없음</span>}
                  </li>
                );
              })}</ul>
            ) : null}
            {projects.length ? (
              <ul className="expert-rows">{projects.map((project) => <li key={project.id}><button type="button" className="link" onClick={() => onOpenProject(project)}><Icon name="project" size={14} /> {project.title}</button></li>)}</ul>
            ) : !data.lent.length ? <p className="team-muted expert-empty">상시 임무가 이름을 댄 프로젝트나 팀원으로 빌려 간 프로젝트가 여기에 모입니다. 프로젝트 기록은 프로젝트에 남습니다.</p> : null}
          </section>
          <Grants api={api} state={state} expert={expert} phone={phone} onChanged={onChanged} />
          {confirm ? (
            <ConfirmDialog title={confirm === "retire" ? `「${expert.name}」 퇴역` : `「${expert.name}」 일시 멈춤`} tone={confirm === "retire" ? "danger" : "primary"}
              lines={[confirm === "retire" ? RETIRE_STAYS : PAUSE_STAYS]} confirmLabel={confirm === "retire" ? "퇴역" : "일시 멈춤"}
              onConfirm={() => calls.state(expert.id, confirm, expert.revision).then(() => { onToast?.(confirm === "retire" ? "퇴역했습니다. 역할 노트와 기억은 남아 있습니다." : "멈췄습니다. 상시 임무가 깨어나지 않습니다."); onChanged(); })}
              onClose={() => setConfirm(null)} />
          ) : null}
        </div>
      </div>
    </main>
  );
}

function Figure({ label, value, attention }: { label: string; value: string; attention?: boolean }) {
  return <div className="ui-stat" role="listitem" data-tone={attention ? "attention" : undefined}><span className="ui-stat-label">{label}</span><span className="ui-stat-value">{value}</span></div>;
}

// ── 참고 자료 (0.6.4 E1) ────────────────────────────────────────────────────────────────────────

function References({ api, expert, phone, pickFolder, pickFile, onChanged, onToast }: {
  api: Api; expert: Expert; phone: boolean; onChanged: () => void; onToast?: (text: string) => void;
  pickFolder: ((title: string) => Promise<string | null>) | null; pickFile: ((title: string) => Promise<string | null>) | null;
}) {
  const calls = expertsApi(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const references = expert.references ?? [];
  const retired = expert.state === "retired";
  const act = (key: string, action: () => Promise<unknown>, said: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { onToast?.(said); setTyped(""); onChanged(); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const add = (kind: "folder" | "file") => {
    const picker = kind === "folder" ? pickFolder : pickFile;
    if (!picker) {
      const path = typed.trim();
      if (!path) { setLine("더할 폴더나 파일의 전체 경로를 적어 주세요."); return; }
      act(kind, () => calls.addReference(expert.id, kind, path), "참고 자료를 더했습니다.");
      return;
    }
    setLine(null);
    void picker(kind === "folder" ? "참고 폴더 선택" : "참고 파일 선택").then((path) => {
      if (path) act(kind, () => calls.addReference(expert.id, kind, path), "참고 자료를 더했습니다.");
    }, (reason) => setLine(errorLine(reason)));
  };
  const editable = !phone && !retired;
  return (
    <section className="expert-section" aria-label="참고 자료" data-expert-references="">
      <SectionLabel count={references.length} action={editable ? (
        <span className="talk-expert-keys">
          <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => add("folder")}><Icon name="folder" size={13} /> 폴더 추가</button>
          <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => add("file")}><Icon name="file" size={13} /> 파일 추가</button>
        </span>
      ) : null}>참고 자료</SectionLabel>
      {editable && (!pickFolder || !pickFile) ? (
        <input className="pn-input" aria-label="참고 자료 경로" placeholder="폴더나 파일의 전체 경로" value={typed} onChange={(event) => setTyped(event.target.value)} />
      ) : null}
      {references.length ? (
        <ul className="expert-rows">{references.map((entry) => (
          <li key={entry.id} data-reference={entry.id}>
            <Icon name={entry.kind === "folder" ? "folder" : "file"} size={14} /> <span>{entry.label}</span> <span className="team-muted">{entry.path}</span>
            {editable ? <> <button type="button" className="text-button small" aria-label={`「${entry.label}」 빼기`} disabled={Boolean(busy)} onClick={() => act(`remove:${entry.id}`, () => calls.removeReference(expert.id, entry.id), "참고 자료에서 뺐습니다.")}>빼기</button></> : null}
          </li>
        ))}</ul>
      ) : <p className="team-muted expert-empty">이 전문가가 읽을 폴더나 파일을 골라 두면, 책상 · 상시 임무 · 커피챗의 대화가 그 자리를 압니다. 읽기만 하고 고치지 않습니다.</p>}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </section>
  );
}

// ── 역할 노트 ──────────────────────────────────────────────────────────────────────────────────

function RoleNote({ api, view, phone, onChanged }: { api: Api; view: ExpertView; phone: boolean; onChanged: () => void }) {
  // 0.5.8 54c: a paired phone edits the role note too when its level is 전부 (the same route, the same revision guard).
  const command = usePhoneCommand(api);
  // Review F3: only a device holding every project (the gateway says so in `deviceEdits`); otherwise one line.
  const canEdit = !phone || (command.may("decide") && view.deviceEdits === true);
  const [editing, setEditing] = useState<{ text: string; base: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  // The revision this screen last wrote or first read: a newer one it did not write was an edit made outside.
  const known = useRef(view.role.revision);
  const outside = view.role.revision > known.current;
  const save = () => {
    if (!editing) return;
    setBusy(true); setLine(null);
    void expertsApi(api).writeRole(view.expert.id, editing.text, editing.base).then((role) => { known.current = role.revision; setEditing(null); onChanged(); }, (reason) => {
      setLine(reason instanceof ApiRequestError && reason.code === "role_changed" ? "역할 노트가 그사이 바뀌었습니다(밖에서 고쳤을 수 있습니다). 고친 글은 그대로 두었으니, 새 글을 본 뒤 다시 저장해 주세요." : errorLine(reason));
      onChanged();
    }).finally(() => setBusy(false));
  };
  const lines = view.role.text.trim().split("\n");
  return (
    <section className="expert-card" aria-label="역할 노트" data-role-revision={view.role.revision}>
      <SectionLabel level={3} action={canEdit && !editing ? <button type="button" className="text-button small" onClick={() => setEditing({ text: view.role.text, base: view.role.revision })}>고치기</button> : null}>역할 노트</SectionLabel>
      {phone && !canEdit && command.may("decide") ? <p className="team-quiet-line" data-role-phone="">{ROLE_NOT_HERE}</p> : null}
      {outside && !editing ? <p className="team-line expert-outside" role="status">밖에서 고쳐졌습니다. 지금 보이는 글이 파일의 새 글입니다. <button type="button" className="link small" onClick={() => { known.current = view.role.revision; onChanged(); }}>확인</button></p> : null}
      {editing ? (
        <form onSubmit={(event) => { event.preventDefault(); save(); }}>
          <textarea className="team-answer-field expert-role-field" rows={12} value={editing.text} aria-label="역할 노트 고치기" onChange={(event) => setEditing({ ...editing, text: event.target.value })} disabled={busy} />
          {line ? <p className="team-line" role="alert">{line}{view.role.revision !== editing.base ? <> <button type="button" className="link small" onClick={() => setEditing({ text: editing.text, base: view.role.revision })}>새 판 위에 내 글로 저장</button></> : null}</p> : null}
          <div className="experts-sheet-keys">
            <button type="button" className="button" disabled={busy} onClick={() => { setEditing(null); setLine(null); }}>취소</button>
            <button type="submit" className="button primary" disabled={busy} aria-busy={busy || undefined}>{busy ? "저장하는 중…" : "저장"}</button>
          </div>
        </form>
      ) : (
        <div className="expert-role-text">{lines.slice(0, 14).map((text, index) => <p key={index} className={/^#/.test(text) ? "expert-role-heading" : undefined}>{text.replace(/^#+\s*/, "") || " "}</p>)}{lines.length > 14 ? <p className="team-muted">…{lines.length - 14}줄 더(고치기에서 모두 보입니다)</p> : null}</div>
      )}
      <p className="expert-foot" title={view.role.path}>역할.md · 사람만 고칩니다 · {view.role.revision}판 <button type="button" className="link small" onClick={() => void navigator.clipboard?.writeText(view.role.path)}>경로 복사</button></p>
    </section>
  );
}

// ── 기억 and 기억 후보 ─────────────────────────────────────────────────────────────────────────

function Memory({ api, view, phone, names, onEvidence, onChanged, onToast }: {
  api: Api; view: ExpertView; phone: boolean; names: { session: (id: string) => Session | null; document: (id: string) => string | null };
  onEvidence: (ref: EvidenceRef) => void; onChanged: () => void; onToast?: (text: string) => void;
}) {
  const calls = expertsApi(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const waiting = view.candidates.filter((candidate) => candidate.state === "offered");
  const act = (key: string, action: () => Promise<unknown>, said?: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { if (said) onToast?.(said); setEditing(null); onChanged(); }, (reason) => { setLine(errorLine(reason)); onChanged(); }).finally(() => setBusy(null));
  };
  // The last change that can still be taken back (every change has 되돌리기; the newest is offered beside the lines).
  const undoable = [...view.history].reverse().find((change) => change.kind !== "undo" && !change.undoneBy) ?? null;
  return (
    <section className="expert-card" aria-label="기억">
      <SectionLabel level={3} count={view.memory.lines.length}>기억</SectionLabel>
      {view.memory.lines.length ? (
        <ul className="expert-memory">
          {view.memory.lines.map((text, index) => (
            <li key={`${index}:${text}`} data-memory-line={index}>
              {editing?.index === index ? (
                <form className="expert-inline" onSubmit={(event) => { event.preventDefault(); act(`edit:${index}`, () => calls.editLine(view.expert.id, index, text, editing.text, view.memory.revision)); }}>
                  <input className="pn-input" value={editing.text} aria-label="기억 한 줄 고치기" onChange={(event) => setEditing({ index, text: event.target.value })} autoFocus />
                  <button type="submit" className="button small" disabled={Boolean(busy)}>저장</button>
                  <button type="button" className="text-button small" onClick={() => setEditing(null)}>취소</button>
                </form>
              ) : (
                <>
                  <span className="expert-memory-text">{text}</span>
                  {!phone ? (
                    <span className="expert-line-keys">
                      <button type="button" className="text-button small" onClick={() => setEditing({ index, text })}>고치기</button>
                      <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act(`remove:${index}`, () => calls.removeLine(view.expert.id, index, text, view.memory.revision), "기억 한 줄을 지웠습니다. 되돌릴 수 있습니다.")}>지우기</button>
                    </span>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="team-muted expert-empty">아직 기억이 없습니다. 일하며 배운 것을 후보로 올리면, 사람이 반영해야 기억이 됩니다.</p>}
      {undoable && !phone ? (
        <p className="expert-foot">마지막 변경: {changeWords(undoable)} <button type="button" className="link small" data-undo={undoable.id} disabled={Boolean(busy)} onClick={() => act("undo", () => calls.undo(view.expert.id, undoable.id), "되돌렸습니다.")}>되돌리기</button></p>
      ) : null}
      <div className="expert-candidates" aria-label="기억 후보">
        <SectionLabel level={3} count={waiting.length} action={waiting.length > 1 && !phone ? <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("all", () => calls.takeAll(view.expert.id), `기억 후보 ${waiting.length}개를 모두 반영했습니다.`)}>모두 반영</button> : null}>기억 후보</SectionLabel>
        {waiting.length ? waiting.map((candidate) => <CandidateLine key={candidate.id} candidate={candidate} names={names} busy={busy} onEvidence={onEvidence}
          onTake={() => act(`take:${candidate.id}`, () => calls.take(view.expert.id, candidate.id), "기억에 반영했습니다.")}
          onDrop={() => act(`drop:${candidate.id}`, () => calls.drop(view.expert.id, candidate.id), "버렸습니다.")} />)
          : <p className="team-muted expert-empty">기다리는 후보가 없습니다.</p>}
      </div>
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </section>
  );
}

const changeWords = (change: MemoryChange) => (change.kind === "add" ? `「${(change.after ?? "").slice(0, 40)}」 반영` : change.kind === "edit" ? `한 줄 고침` : change.kind === "remove" ? `「${(change.before ?? "").slice(0, 40)}」 지움` : "되돌림");

function CandidateLine({ candidate, names, busy, onEvidence, onTake, onDrop }: {
  candidate: MemoryCandidate; names: { session: (id: string) => Session | null; document: (id: string) => string | null }; busy: string | null;
  onEvidence: (ref: EvidenceRef) => void; onTake: () => void; onDrop: () => void;
}) {
  const source = candidateSource(candidate, names);
  const ref = candidate.evidence[0];
  const openable = ref && ((ref.kind === "item" && names.session(ref.sessionId)) || (ref.kind === "document" && names.document(ref.artifactId)));
  return (
    <div className="expert-candidate" data-candidate={candidate.id}>
      <div>
        <p className="expert-candidate-text">{candidate.text}</p>
        <p className="expert-foot">{source ? <>출처: {openable ? <button type="button" className="link small" onClick={() => onEvidence(ref!)}>{source}</button> : source} · </> : null}{when(candidate.at)}</p>
      </div>
      <span className="expert-line-keys">
        <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={onDrop}>{busy === `drop:${candidate.id}` ? "버리는 중…" : "버림"}</button>
        <button type="button" className="button small" disabled={Boolean(busy)} onClick={onTake}>{busy === `take:${candidate.id}` ? "반영하는 중…" : "반영"}</button>
      </span>
    </div>
  );
}

// ── 상시 임무 ─────────────────────────────────────────────────────────────────────────────────

function Missions({ api, state, expert, missions, phone, onChanged, onOpenSession, onAdd, onToast, pickFolder = null }: {
  api: Api; state: State; expert: Expert; missions: MissionView[]; phone: boolean; onChanged: () => void;
  onOpenSession: (session: Session) => void; onAdd?: (expert: Expert) => void; onToast?: (text: string) => void;
  pickFolder?: ((title: string) => Promise<string | null>) | null;
}) {
  const shown = missions.filter((entry) => entry.mission.state !== "ended");
  const ended = missions.filter((entry) => entry.mission.state === "ended");
  return (
    <section className="expert-section" aria-label="상시 임무">
      <SectionLabel count={shown.length} action={!phone && onAdd && expert.state !== "retired" ? <button type="button" className="text-button small" onClick={() => onAdd(expert)}><Icon name="plus" size={13} /> 상시 임무</button> : null}>상시 임무</SectionLabel>
      {shown.length ? <div className="expert-missions">{shown.map((entry) => <MissionCard key={entry.mission.id} api={api} state={state} expert={expert} entry={entry} phone={phone} onChanged={onChanged} onOpenSession={onOpenSession} onToast={onToast} pickFolder={pickFolder} />)}</div>
        : <p className="team-muted expert-empty">상시 임무가 없습니다.</p>}
      {ended.length ? <details className="expert-past"><summary>끝낸 임무 {ended.length}</summary><ul className="expert-rows">{ended.map((entry) => <li key={entry.mission.id}>{entry.mission.purpose}</li>)}</ul></details> : null}
    </section>
  );
}

function MissionCard({ api, state, expert, entry, phone, onChanged, onOpenSession, onToast, pickFolder = null }: {
  api: Api; state: State; expert: Expert; entry: MissionView; phone: boolean; onChanged: () => void; onOpenSession: (session: Session) => void; onToast?: (text: string) => void;
  /** 0.6.4 E2: the PC's folder chooser for 지켜보는 폴더; absent: the path is typed. */
  pickFolder?: ((title: string) => Promise<string | null>) | null;
}) {
  const { mission, schedules, runs, limits } = entry;
  const calls = expertsApi(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [form, setForm] = useState<{ purpose: string; minImpact: "medium" | "high"; note: string; sources: Watch[]; folder: string; url: string } | null>(null);
  const [ending, setEnding] = useState(false);
  const mark = missionRowState(mission.state);
  const act = (key: string, action: () => Promise<unknown>, said?: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { if (said) onToast?.(said); setForm(null); onChanged(); }, (reason) => { setLine(errorLine(reason)); onChanged(); }).finally(() => setBusy(null));
  };
  const folders = mission.sources.filter((source) => source.kind === "folder");
  const conversation = mission.sessionId ? state.sessions[mission.sessionId] : undefined;
  const off = expert.state !== "active";
  return (
    <article className="ui-card expert-mission" data-mission={mission.id} data-state-word={mark.word}>
      <span className="ui-card-tags"><StateMark state={mark} size={14} /> <span className={`row-state tone-${mark.tone}`}>{mark.word}</span> <span>{AUTONOMY_WORD[mission.autonomy]}</span></span>
      {form ? (
        <form className="expert-mission-form" onSubmit={(event) => { event.preventDefault(); act("edit", () => calls.editMission(expert.id, mission.id, { purpose: form.purpose, notifyWhen: { minImpact: form.minImpact, note: form.note }, ...(sameSources(form.sources, mission.sources) ? {} : { sources: form.sources }) }, mission.revision), "임무를 고쳤습니다."); }}>
          <label className="experts-sheet-label">맡는 일<textarea className="team-answer-field" rows={2} value={form.purpose} onChange={(event) => setForm({ ...form, purpose: event.target.value })} /></label>
          <label className="experts-sheet-label">알리는 기준
            <select className="pn-input" value={form.minImpact} onChange={(event) => setForm({ ...form, minImpact: event.target.value as "medium" | "high" })}><option value="medium">중간 이상</option><option value="high">큰 것만</option></select>
          </label>
          <label className="experts-sheet-label">무엇을 알릴지<input className="pn-input" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></label>
          {/* 0.6.4 E2: 지켜보는 폴더 and 읽는 자료 (the gateway checks each: a folder that exists, a web address it may read). */}
          <div className="experts-sheet-label" role="group" aria-label="지켜보는 폴더와 읽는 자료">지켜보는 폴더와 읽는 자료
            {form.sources.length ? <ul className="expert-rows">{form.sources.map((source, index) => {
              const shown = source.kind === "folder" ? source.path : source.kind === "url" ? source.url : watchWords(source, state.works);
              return <li key={`${source.kind}:${shown}`}><Icon name={source.kind === "folder" ? "folder" : "file"} size={14} /> <span>{shown}</span> <button type="button" className="text-button small" aria-label={`「${shown}」 빼기`} onClick={() => setForm({ ...form, sources: form.sources.filter((_entry, at) => at !== index) })}>빼기</button></li>;
            })}</ul> : <span className="team-muted">살펴볼 곳이 없습니다.</span>}
            {!pickFolder ? <input className="pn-input" aria-label="지켜볼 폴더 경로" placeholder="폴더의 전체 경로" value={form.folder} onChange={(event) => setForm({ ...form, folder: event.target.value })} /> : null}
            <button type="button" className="text-button small" onClick={() => {
              const put = (path: string | null) => { const value = path?.trim(); if (value) setForm((now) => (now && !now.sources.some((entry) => entry.kind === "folder" && entry.path === value) ? { ...now, folder: "", sources: [...now.sources, { kind: "folder", path: value }] } : now)); };
              if (pickFolder) void pickFolder("지켜볼 폴더 선택").then(put, (reason) => setLine(errorLine(reason))); else put(form.folder);
            }}><Icon name="folder" size={13} /> 지켜볼 폴더 더하기</button>
            <input className="pn-input" aria-label="읽을 웹 주소" placeholder="https://" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} />
            <button type="button" className="text-button small" onClick={() => { const value = form.url.trim(); if (value && !form.sources.some((entry) => entry.kind === "url" && entry.url === value)) setForm({ ...form, url: "", sources: [...form.sources, { kind: "url", url: value }] }); }}>웹 주소 더하기</button>
          </div>
          <div className="experts-sheet-keys"><button type="button" className="button" onClick={() => setForm(null)}>취소</button><button type="submit" className="button primary" disabled={Boolean(busy) || !form.purpose.trim()}>저장</button></div>
        </form>
      ) : <h3 className="expert-mission-purpose">{mission.purpose}</h3>}
      <dl className="expert-facts">
        <dt>깨우는 것</dt><dd>{wakeLine(mission.wakeOn, schedules)}{mission.precheck !== "none" ? " · 바뀐 것이 없으면 엔진을 부르지 않음" : ""}</dd>
        {folders.length ? <><dt>지켜보는 폴더</dt><dd>{folders.map((source) => watchWords(source, state.works)).join(", ")}</dd></> : null}
        {mission.sources.length > folders.length ? <><dt>읽는 자료</dt><dd>{mission.sources.filter((source) => source.kind !== "folder").map((source) => watchWords(source, state.works)).join(", ")}</dd></> : null}
        <dt>알리는 기준</dt><dd>영향 {MIN_IMPACT_WORD[mission.notifyWhen.minImpact]}{mission.notifyWhen.note ? ` · ${mission.notifyWhen.note}` : ""}</dd>
        <dt>다시 볼 날</dt><dd>{mission.reviewAt ? when(mission.reviewAt) : "정하지 않음"}</dd>
        {limits ? <MissionLimitLines limits={limits} /> : null}
      </dl>
      <ul className="expert-runs" aria-label="마지막 실행">
        {runs.slice(0, 3).map((run) => { const runMark = missionRunRowState(run); return <li key={run.id} data-run={run.id} data-run-limit={run.limit?.kind ?? undefined}><span className="expert-run-when">{when(run.at)}</span><StateMark state={runMark} size={13} /> <span className={`row-state tone-${runMark.tone}`}>{runMark.word}</span>{run.why && (run.status !== "sent" || run.today) ? <span className="team-muted"> · {run.why}</span> : null}{run.today && !run.why ? <span className="team-muted"> · 오늘 {run.today}번째</span> : null}{run.files?.length ? <span className="team-muted" data-run-files=""> · 깨운 파일: {fileNames(run.files)}</span> : null}</li>; })}
        {!runs.length ? <li className="team-muted">아직 깨어난 적이 없습니다.</li> : null}
      </ul>
      {schedules.length && !phone ? (
        <div className="expert-schedules">{schedules.map((schedule) => (
          <label key={schedule.id} className="expert-schedule"><input type="checkbox" checked={schedule.enabled} disabled={Boolean(busy) || off || mission.state !== "active"} onChange={(event) => act(`schedule:${schedule.id}`, () => calls.setSchedule(schedule.id, event.target.checked), event.target.checked ? "예약을 켰습니다." : "예약을 껐습니다.")} /> 예약 켜기 · {wakeLine(["schedule"], [{ ...schedule, enabled: true }])}</label>
        ))}</div>
      ) : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      <div className="expert-mission-keys">
        {conversation ? <button type="button" className="text-button small" onClick={() => onOpenSession(conversation)}>임무 대화</button> : null}
        {!phone ? (
          <>
            {mission.state === "active" ? <button type="button" className="button small" disabled={Boolean(busy) || off} title={off ? "전문가가 멈춰 있습니다" : "지금 한 번 깨워 살펴보게 합니다"} onClick={() => act("look", () => calls.lookNow(expert.id, mission.id), "지금 한 번 살펴보라고 보냈습니다.")}>{busy === "look" ? "보내는 중…" : "지금 한 번 살펴보기"}</button> : null}
            {mission.state === "active" ? <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("pause", () => calls.missionState(expert.id, mission.id, "pause", mission.revision), "임무를 멈췄습니다.")}>일시 멈춤</button>
              : <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("resume", () => calls.missionState(expert.id, mission.id, "resume", mission.revision), "다시 켰습니다. 예약은 직접 켭니다.")}>다시 켜기</button>}
            {!form ? <button type="button" className="text-button small" onClick={() => setForm({ purpose: mission.purpose, minImpact: mission.notifyWhen.minImpact, note: mission.notifyWhen.note, sources: mission.sources, folder: "", url: "" })}>고치기</button> : null}
            <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => setEnding(true)}>끝내기</button>
          </>
        ) : null}
      </div>
      {ending ? <ConfirmDialog title="상시 임무 끝내기" lines={["끝낸 임무는 다시 켤 수 없습니다. 예약은 꺼지고, 임무 대화와 지난 실행 기록은 그대로 남습니다."]} confirmLabel="끝내기"
        onConfirm={() => calls.missionState(expert.id, mission.id, "end", mission.revision).then(onChanged)} onClose={() => setEnding(false)} /> : null}
    </article>
  );
}

/** 0.6.4 E2: the sources unchanged (then the PATCH leaves them, and the precheck's baseline, as they are). */
const sameSources = (a: readonly Watch[], b: readonly Watch[]) => JSON.stringify(a) === JSON.stringify(b);

// ── 사안 ──────────────────────────────────────────────────────────────────────────────────────

function Cases({ api, state, cases, phone, onChanged, onOpenProject, onOpenSession, onToast }: {
  api: Api; state: State; cases: Case[]; phone: boolean; onChanged: () => void; onOpenProject: (work: Work) => void; onOpenSession?: (session: Session) => void; onToast?: (text: string) => void;
}) {
  const open = cases.filter((entry) => entry.state === "open" || entry.state === "offered" || entry.state === "snoozed").sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  const past = cases.filter((entry) => !open.includes(entry));
  const [propose, setPropose] = useState(false);
  useEffect(() => { let live = true; void proposeRouteExists(api).then((exists) => { if (live) setPropose(exists); }); return () => { live = false; }; }, [api]);
  return (
    <section className="expert-section" aria-label="사안">
      <SectionLabel count={open.length}>사안</SectionLabel>
      {open.length ? open.map((entry) => <CaseItem key={entry.id} api={api} state={state} entry={entry} phone={phone} propose={propose} onChanged={onChanged} onOpenProject={onOpenProject} onOpenSession={onOpenSession} onToast={onToast} />)
        : <p className="team-muted expert-empty">지금 알릴 사안이 없습니다.</p>}
      {past.length ? (
        <details className="expert-past"><summary>지난 사안 {past.length}</summary>
          <ul className="expert-rows">{past.map((entry) => { const mark = caseRowState(entry.state); return <li key={entry.id}><StateMark state={mark} size={13} /> <span className={`row-state tone-${mark.tone}`}>{mark.word}</span> {entry.title}{entry.workId && state.works[entry.workId] ? <> → <button type="button" className="link small" onClick={() => onOpenProject(state.works[entry.workId!]!)}>{state.works[entry.workId]!.title}</button></> : null}</li>; })}</ul>
        </details>
      ) : null}
    </section>
  );
}
const rank = (entry: Case) => (entry.state === "snoozed" ? 1 : 0);

export function CaseItem({ api, state, entry, phone, propose, onChanged, onOpenProject, onOpenSession, onToast, compact }: {
  api: Api; state: State; entry: Case; phone: boolean; propose: boolean; onChanged: () => void; onOpenProject?: (work: Work) => void;
  /** (D2) 프로젝트로 / 기존 프로젝트에 넣기 over the propose route: the creator's conversation opens with its plan beside it. */
  onOpenSession?: (session: Session) => void; onToast?: (text: string) => void; compact?: boolean;
}) {
  const calls = expertsApi(api);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [view, setView] = useState<CaseView | null>(null);
  const mark = caseRowState(entry.state);
  useEffect(() => { if (compact || phone) return; let live = true; void calls.caseView(entry.id).then((answer) => { if (live) setView(answer); }, () => undefined); return () => { live = false; }; }, [entry.id, entry.updatedAt, compact, phone]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = (key: string, action: () => Promise<unknown>, said: string) => {
    setBusy(key); setLine(null);
    void action().then(() => { onToast?.(said); onChanged(); }, (reason) => { setLine(errorLine(reason)); onChanged(); }).finally(() => setBusy(null));
  };
  const finders = [...new Set(entry.discoveries.map((found) => found.expertId))];
  const finderNames = finders.map((id) => Object.values(state.works).find((work) => work.expertHome?.expertId === id)?.title ?? "전문가");
  const projects = Object.values(state.works).filter((work) => !work.archivedAt && !work.messengerHome && !work.expertHome && !work.creatorHome).sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <article className="ui-card expert-case" data-case={entry.id} data-state-word={mark.word}>
      <span className="ui-card-tags"><StateMark state={mark} size={14} /> <span className={`row-state tone-${mark.tone}`}>{mark.word}</span> <span>영향 {IMPACT_WORD[entry.impact]}</span>{entry.deadline ? <span>마감 {when(entry.deadline)}</span> : null}{entry.state === "snoozed" && entry.snoozedUntil ? <span>{when(entry.snoozedUntil)}까지 미룸</span> : null}</span>
      <h3 className="expert-case-title">{entry.title}</h3>
      {!compact ? <p className="expert-case-summary">{entry.summary}</p> : null}
      <p className="expert-foot">찾은 이: {finderNames.join(", ")} · 자료: {entry.sources.slice(0, 3).map(sourceWords).join(", ")}{entry.sources.length > 3 ? ` 외 ${entry.sources.length - 3}개` : ""}</p>
      {view?.candidates.length ? (
        <div className="expert-merge" aria-label="합치기 후보">
          {view.candidates.map((candidate) => (
            <div key={candidate.caseId} className="expert-merge-pair">
              <span className="expert-merge-side"><strong>이 사안</strong> {entry.title}</span>
              <span className="expert-merge-side"><strong>{candidate.why === "source" ? "같은 자료를 쓴 사안" : "이름이 같은 사안"}</strong> {candidate.title}</span>
              {!phone ? <span className="expert-line-keys">
                <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => act(`merge:${candidate.caseId}`, () => calls.merge(entry.id, candidate.caseId), "같은 일로 합쳤습니다.")}>같은 일로 합치기</button>
                <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act(`separate:${candidate.caseId}`, () => calls.separate(entry.id, candidate.caseId), "다른 일로 두었습니다.")}>다른 일</button>
              </span> : null}
            </div>
          ))}
        </div>
      ) : null}
      {linking ? (
        <div className="expert-inline">
          <select className="pn-input" aria-label="넣을 프로젝트" defaultValue="" onChange={(event) => { const workId = event.target.value; if (workId) { setLinking(false); act("link", () => (propose ? calls.propose(entry.id, workId).then((answer) => { if (answer.session) onOpenSession?.(answer.session); }) : calls.link(entry.id, workId)), propose ? `「${state.works[workId]?.title ?? "프로젝트"}」에 넣는 계획을 크리에이터가 씁니다.` : `「${state.works[workId]?.title ?? "프로젝트"}」에 넣었습니다.`); } }}>
            <option value="" disabled>프로젝트 고르기</option>
            {projects.map((work) => <option key={work.id} value={work.id}>{work.title}</option>)}
          </select>
          <button type="button" className="text-button small" onClick={() => setLinking(false)}>취소</button>
        </div>
      ) : null}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
      <div className="expert-mission-keys">
        {!phone && propose && entry.state !== "snoozed" ? <button type="button" className="button small primary" data-case-key="propose" disabled={Boolean(busy)} onClick={() => act("propose", () => calls.propose(entry.id, "new").then((answer) => { if (answer.session) onOpenSession?.(answer.session); }), "새 프로젝트 계획을 크리에이터가 씁니다.")}>프로젝트로</button> : null}
        {!phone ? <button type="button" className="button small" disabled={Boolean(busy)} onClick={() => setLinking(true)}>기존 프로젝트에 넣기</button> : null}
        {entry.state !== "snoozed" ? <button type="button" className="text-button small" data-case-key="snooze" disabled={Boolean(busy)} onClick={() => act("snooze", () => calls.caseAction(entry.id, "snooze"), "내일 다시 알립니다.")}>{busy === "snooze" ? "미루는 중…" : "나중에"}</button> : null}
        <button type="button" className="text-button small" data-case-key="dismiss" disabled={Boolean(busy)} onClick={() => act("dismiss", () => calls.caseAction(entry.id, "dismiss"), "넘겼습니다.")}>넘기기</button>
        {!phone ? <button type="button" className="text-button small" disabled={Boolean(busy)} onClick={() => act("resolve", () => calls.caseAction(entry.id, "resolve"), "끝난 사안으로 두었습니다.")}>끝남</button> : null}
        {onOpenProject && entry.workId && state.works[entry.workId] ? <button type="button" className="link small" onClick={() => onOpenProject(state.works[entry.workId!]!)}>프로젝트 열기</button> : null}
      </div>
      {!compact && onOpenSession ? <AskBlock api={api} state={state} about={{ kind: "case", caseId: entry.id }} phone={phone} onOpenSession={onOpenSession} /> : null}
    </article>
  );
}

function ProposalLine({ proposal, state, onOpenSession }: { proposal: ProposalSummary; state: State; onOpenSession: (session: Session) => void }) {
  const session = proposal.creatorSessionId ? state.sessions[proposal.creatorSessionId] : undefined;
  const word = { draft: "쓰는 중", offered: "제안함", interviewing: "묻고 쓰는 중", approved: "승인됨", provisioning: "만드는 중", active: "진행 중", declined: "하지 않기로 함", expired: "기한 지남", superseded: "새 제안으로 바뀜" }[proposal.state];
  return <li><span className="row-state">{word}</span> {proposal.title || "제목 없는 제안"}{session ? <> <button type="button" className="link small" onClick={() => onOpenSession(session)}>계획 보기</button></> : null}</li>;
}

// ── 허락 범위 ──────────────────────────────────────────────────────────────────────────────────

function Grants({ api, state, expert, phone, onChanged }: { api: Api; state: State; expert: Expert; phone: boolean; onChanged: () => void }) {
  const [grants, setGrants] = useState<ApprovalGrant[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [record, setRecord] = useState(false);
  useEffect(() => {
    if (phone) return;
    let live = true;
    void teamApi(api).grants(expert.homeWorkId).then((answer) => { if (live) setGrants(answer.grants.filter((grant) => "expertId" in grant.subject && grant.subject.expertId === expert.id)); }, () => { if (live) setGrants([]); });
    return () => { live = false; };
  }, [api, expert.homeWorkId, expert.id, phone, tick, expert.revision]);
  if (phone) return null;
  const act = (grant: ApprovalGrant, action: "pause" | "resume" | "revoke") => {
    setBusy(grant.id); setLine(null);
    void teamApi(api).grantAction(grant.id, action).then(() => { setTick((count) => count + 1); onChanged(); }, (reason) => setLine(errorLine(reason))).finally(() => setBusy(null));
  };
  const live = (grants ?? []).filter((grant) => grant.state !== "revoked");
  return (
    <section className="expert-section" aria-label="허락 범위">
      <SectionLabel count={live.length} action={grants?.length ? <button type="button" className="text-button small" data-grant-record="" onClick={() => setRecord(true)}>기록 보기</button> : null}>허락 범위</SectionLabel>
      {record && grants ? <AuditSheet api={api} state={state} title={`전문가 「${expert.name}」의 허락 범위`} grantIds={grants.map((grant) => grant.id)} onClose={() => setRecord(false)} /> : null}
      {!grants ? <p className="team-muted expert-empty">허락 범위를 읽는 중입니다.</p> : !live.length ? <p className="team-muted expert-empty">상시 임무가 아직 깨어나지 않아 허락 범위가 없습니다. 둘러보기는 읽기만 하는 좁은 범위로 돕니다.</p> : live.map((grant) => {
        const mark = grantRowState(grant.state);
        return (
          <article key={grant.id} className="ui-card expert-grant" data-grant={grant.id}>
            <span className="ui-card-tags"><StateMark state={mark} size={14} /> <span className={`row-state tone-${mark.tone}`}>{GRANT_STATE_WORD[grant.state]}</span></span>
            <ul className="team-plan-list plain">{grantLines(grant).map((text) => <li key={text}>{text}</li>)}</ul>
            {outsideWarning(grant) ? <p className="team-line" role="note" data-grant-warning="">{outsideWarning(grant)}</p> : null}
            <div className="expert-mission-keys">
              {grant.state === "active" ? <button type="button" className="text-button small" disabled={busy === grant.id} onClick={() => act(grant, "pause")}>일시 멈춤</button> : grant.state === "paused" ? <button type="button" className="text-button small" disabled={busy === grant.id} onClick={() => act(grant, "resume")}>다시 켜기</button> : null}
              <button type="button" className="text-button small" disabled={busy === grant.id} onClick={() => act(grant, "revoke")}>거두기</button>
            </div>
          </article>
        );
      })}
      {line ? <p className="team-line" role="alert">{line}</p> : null}
    </section>
  );
}

// ── 0.5.7 F1 / F3: what the limits say about one mission (read fields `MissionView.limits`) ────────────────────

const LIMIT_PENDING: Record<"budget" | "busy" | "usage" | "quiet", string> = { budget: "내일 한도가 풀릴 때", busy: "지금 살펴보는 일이 끝나면", usage: "사용 한도가 풀릴 때", quiet: "늘린 간격이 지나면" };
const WATCH_WORD: Record<FolderWatchState["state"], string> = { watching: "지켜보는 중", paused: "폴더가 없어 멈춤(다시 생기면 이어서 지켜봄)", refused: "지켜볼 수 없는 곳", off: "꺼짐" };
const clockWords = (at: number) => { const date = new Date(at); return `${new Date(at).toDateString() === new Date().toDateString() ? "" : `${date.getMonth() + 1}월 ${date.getDate()}일 `}${date.getHours()}시 ${date.getMinutes()}분`; };
const gapWords = (ms: number) => (ms >= 86_400_000 ? `${Math.round(ms / 86_400_000)}일` : ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)}시간` : `${Math.max(1, Math.round(ms / 60_000))}분`);
/** Files by name (the last part of the path), at most three, then how many more. */
export const fileNames = (files: string[]) => `${files.slice(0, 3).map((file) => file.split(/[\\/]/).pop() ?? file).join(", ")}${files.length > 3 ? ` 외 ${files.length - 3}개` : ""}`;

export function MissionLimitLines({ limits }: { limits: MissionLimits }) {
  return (
    <>
      <dt>오늘</dt><dd data-mission-today="">{limits.perDay ? `오늘 ${limits.today}번 / 하루 ${limits.perDay}번` : `오늘 ${limits.today}번`}</dd>
      {limits.lastRefusal ? <><dt>깨우지 않음</dt><dd data-mission-refusal="">{limits.lastRefusal.why} <span className="team-muted">({clockWords(limits.lastRefusal.at)})</span></dd></> : null}
      {limits.pending ? <><dt>모아 둔 깨움</dt><dd data-mission-pending="">{limits.pending.at ? `${clockWords(limits.pending.at)}에 깨움` : "곧 깨움"} · {LIMIT_PENDING[limits.pending.kind]}{limits.pending.folded > 1 ? ` · ${limits.pending.folded}번을 한 번으로` : ""}{limits.pending.files.length ? ` · 파일: ${fileNames(limits.pending.files)}` : ""}</dd></> : null}
      {limits.quiet ? <><dt>간격</dt><dd data-mission-quiet="">간격을 늘림: {gapWords(limits.quiet.gapMs)}{limits.quiet.line ? <span className="team-muted"> · {limits.quiet.line}</span> : null}</dd></> : null}
      {limits.watches.map((watch) => (
        <span key={watch.path} style={{ display: "contents" }}><dt>폴더 {watch.path.split(/[\\/]/).filter(Boolean).pop()}</dt><dd data-watch-state={watch.state}>{WATCH_WORD[watch.state]}{watch.line ? <span className="team-muted"> · {watch.line}</span> : null}</dd></span>
      ))}
    </>
  );
}
