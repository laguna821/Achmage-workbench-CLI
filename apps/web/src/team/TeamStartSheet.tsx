import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EFFORT_LABEL, PROVIDER_LABEL, type ProposalApproval, type ProposalView, type Provider, type TeamReviewOptions, type TeamReviewRole, type TeamStartReview } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { restoreSurfaceFocus } from "../components/controls/menu-navigation.ts";
import { codeOf, errorLine, teamApi } from "./team-api.ts";
import { loadReview, reconcileReview, reviewDefaults, type ReviewEdits } from "./review-draft.ts";
import { grantLines } from "./team-words.ts";
import "./team-start.css";

const providers: Provider[] = ["codex", "claude", "gemini"];
const fieldNames = { name: "역할", duty: "목표", leaves: "결과", provider: "엔진", model: "모델", effort: "추론 강도", instructions: "개별 지시", access: "권한", browser: "웹 탭", writePaths: "쓰기 경로", assignment: "담당", projectReadsOnly: "자료 읽기 범위", excludedMcp: "MCP 도구" };
type Loaded = { view: ProposalView; options: TeamReviewOptions; storage: string };

export function TeamStartSheet({ api, proposalId, hash, onClose, onStarted }: {
  api: Api; proposalId: string; hash: string; onClose(): void; onStarted(result: ProposalApproval): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), opener = useRef(document.activeElement), sending = useRef(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null), [edits, setEdits] = useState<ReviewEdits | null>(null);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [refresh, setRefresh] = useState(0);
  useLayoutEffect(() => {
    const surface = dialog.current;
    if (surface?.showModal) surface.showModal(); else surface?.setAttribute("open", "");
    return () => restoreSurfaceFocus(opener.current, surface);
  }, []);
  useEffect(() => {
    let live = true;
    const calls = teamApi(api);
    void (async () => {
      const view = await calls.proposal(proposalId);
      const plan = view.proposal.revisions.at(-1);
      if (!plan || view.proposal.approvedHash) throw new Error("이미 정한 작전지도이거나 검토할 판이 없습니다.");
      const options = await calls.reviewOptions(proposalId, plan.hash);
      if (!live) return;
      const storage = JSON.stringify(["workbench-team-review-v1", options.hostId, proposalId]);
      setLoaded({ view, options, storage });
      setEdits(reconcileReview(plan.hash, reviewDefaults(plan, options), loadReview(storage)));
      setMessage(plan.hash === hash ? "" : "새 판을 불러왔습니다. 남겨 둔 편집을 확인해 주세요.");
    })().catch(error => { if (live) setMessage(errorLine(error)); });
    return () => { live = false; };
  }, [api, proposalId, hash, refresh]);
  const persist = (next: ReviewEdits) => {
    setEdits(next);
    if (loaded) try { localStorage.setItem(loaded.storage, JSON.stringify(next)); } catch { /* available for this open sheet */ }
  };
  const draft = edits?.draft, plan = loaded?.view.proposal.revisions.at(-1);
  const change = (patch: Partial<TeamStartReview>) => { if (edits) persist({ ...edits, draft: { ...edits.draft, ...patch } }); };
  const roleChange = (key: string, patch: Partial<TeamReviewRole>) => change({ roles: draft?.roles.map(role => role.key === key ? { ...role, ...patch } : role) });
  const assign = (index: number, key: string) => change({ assignments: draft?.assignments.map((value, i) => i === index ? key : value) });
  const duplicate = draft?.roles.some((r, i, all) => all.some((other, j) => j !== i && r.name.trim() === other.name.trim()));
  const incomplete = draft?.roles.find(r => !r.name.trim() || !r.duty.trim() || !r.leaves.trim());
  const vacant = draft?.assignments.findIndex(key => !draft.roles.some(r => r.key === key)) ?? -1;
  const problem = !draft?.roles.length ? "팀원을 한 명 이상 정해 주세요." : duplicate ? "팀원별로 다른 역할 이름을 적어 주세요."
    : incomplete ? `「${incomplete.name || "새 팀원"}」의 역할 이름·목표·결과를 채워 주세요.`
    : vacant >= 0 ? `${vacant + 1}단계를 맡을 팀원을 정해 주세요.` : edits?.conflicts.length ? "새 판과 겹치는 변경을 확인해 주세요." : "";
  const unanswered = plan?.openQuestions.filter(q => !q.answer) ?? [];
  const start = async () => {
    if (!edits || !loaded || problem || sending.current) return;
    sending.current = true; setBusy(true); setMessage("");
    try {
      const review = { ...edits.draft, roles: edits.draft.roles.map(role => ({ ...role, writePaths: role.writePaths?.map(path => path.trim()).filter(Boolean) ?? null })) };
      const result = await teamApi(api).startReview(proposalId, edits.hash, review, unanswered.length > 0);
      try { localStorage.removeItem(loaded.storage); } catch { /* storage unavailable */ }
      onStarted(result);
    } catch (error) {
      setMessage(errorLine(error));
      if (codeOf(error) === "proposal_changed") setRefresh(n => n + 1);
    } finally { sending.current = false; setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} className="team-start-sheet" aria-label="작전지도 최종 검토" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header><div><h2>작전지도 최종 검토</h2>{plan && <p>{plan.title} · {loaded!.view.proposal.revisions.length}판 · 팀원 {draft?.roles.length}명 · {plan.steps.length}단계</p>}</div>
      <button type="button" aria-label="검토창 닫기" className="button" disabled={busy} onClick={onClose}>닫기</button></header>
    <div className="team-start-body">
    {draft && edits && loaded && plan ? <fieldset disabled={busy}>
      <p className="team-start-goal">{plan.goal}</p>
      <details><summary>완료 기준과 인계 순서</summary><ul>{plan.doneCriteria.map((c,i) => <li key={i}>{c}</li>)}</ul>
        <ol>{plan.steps.map(step => <li key={step.seq}>{step.instruction} {step.handsOver.length ? "→ " + step.handsOver.join(", ") : ""}</li>)}</ol></details>
      <details><summary>작전지도에 적힌 파일·도구·실행 한도</summary><ul>{grantLines(plan.grant).map((line,i) => <li key={i}>{line}</li>)}</ul></details>
      <label className="team-start-toggle"><input type="checkbox" checked={draft.localAccess} onChange={e => change({ localAccess: e.target.checked })} />팀 기본 권한 · 내 PC 팀 풀오토</label>
      <p className="team-start-note">{draft.localAccess ? "팀원이 내 PC에서 수행하는 작업에 적용합니다. 보호 경로·외부 발송·실행 한도는 계속 검사합니다." : "작전지도에 승인된 파일·명령·도구 범위로 진행합니다."}</p>
      {draft.roles.map((role, i) => {
        const engine = loaded.options.engines.find(e => e.provider === role.provider);
        const models = engine?.models ?? [];
        const inherited = role.source ? loaded.options.defaults[role.source] : null;
        const defaultId = (inherited?.provider === role.provider ? inherited.model : null) ?? engine?.modelDefault?.model;
        const recommended = models.find(m => m.isDefault);
        const model = models.find(m => m.id === (role.model ?? defaultId ?? recommended?.id));
        const level = role.effort ?? (role.model || inherited?.model !== model?.id ? null : inherited?.effort) ?? (engine?.modelDefault?.model === model?.id ? engine?.modelDefault?.effort : null) ?? model?.defaultEffort;
        const basis = plan.roles.find(r => r.name === role.source);
        const field = (name: string) => `${role.name || "새 팀원"} ${name}`;
        return <details key={role.key} className="team-start-member" open={role.source === null ? true : undefined}>
          <summary><span><strong>{role.name || "새 팀원"}</strong><span>{role.duty} → {role.leaves}</span></span>
            <span className="team-start-meta">{PROVIDER_LABEL[role.provider]} · {model?.label ?? role.model ?? defaultId ?? "엔진 권장 모델"} · {level ? EFFORT_LABEL[level] ?? level : "엔진 권장 강도"}<small>{role.access === "plan" ? "작전지도 범위" : "팀 권한 상속"}</small></span></summary>
          <div className="team-start-fields">
            <label>역할 이름<input maxLength={40} value={role.name} onChange={e => roleChange(role.key, { name: e.target.value })} /></label>
            <label>맡은 목표<textarea maxLength={400} value={role.duty} onChange={e => roleChange(role.key, { duty: e.target.value })} /></label>
            <label>남길 결과<textarea maxLength={400} value={role.leaves} onChange={e => roleChange(role.key, { leaves: e.target.value })} /></label>
            <label>AI 엔진<select aria-label={field("AI 엔진")} value={role.provider} onChange={e => roleChange(role.key, { provider: e.target.value as Provider, model: null, effort: null })}>{providers.map(p => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}</select></label>
            <button type="button" className="text-button" onClick={async () => {
              try {
                const [status] = await api.refreshProviders(role.provider, true);
                const options = await teamApi(api).reviewOptions(proposalId, plan.hash);
                setLoaded(current => current ? { ...current, options } : current);
                setMessage(status?.catalog?.error || status?.error || (status?.models.length ?? 0) + "개 모델을 확인했습니다.");
              } catch (error) { setMessage(errorLine(error)); }
            }}>모델 목록 새로고침</button>
            <label>하위 모델<select aria-label={field("하위 모델")} value={role.model ?? ""} onChange={e => roleChange(role.key, { model: e.target.value || null, effort: null })}><option value="">엔진·프로필 기본값</option>{role.model && !model && <option value={role.model}>{role.model} (목록에서 확인 필요)</option>}{models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
            <label>추론 강도<select aria-label={field("추론 강도")} value={role.effort ?? ""} disabled={!model?.efforts.length} onChange={e => roleChange(role.key, { model: role.model ?? model?.id ?? null, effort: e.target.value || null })}><option value="">엔진·프로필 기본값</option>{model?.efforts.map(v => <option key={v} value={v}>{EFFORT_LABEL[v] ?? v}</option>)}</select></label>
            <label>팀원 권한<select aria-label={field("권한")} value={role.access} onChange={e => roleChange(role.key, { access: e.target.value as TeamReviewRole["access"], writePaths: null, projectReadsOnly: false, excludedMcp: [] })}><option value="inherit">팀 기본 권한 상속</option><option value="plan">작전지도 범위 사용</option></select></label>
            <label className="team-start-toggle"><input type="checkbox" checked={role.browser} onChange={e => roleChange(role.key, { browser: e.target.checked })} />프로젝트 웹 탭 도구 사용</label>
            {role.access === "plan" && <div><label className="team-start-toggle"><input type="checkbox" checked={role.writePaths !== null} onChange={e => roleChange(role.key, { writePaths: e.target.checked ? [] : null })} />파일 편집 자동 허용 경로 좁히기</label>
              {role.writePaths !== null && <label>프로젝트 안 경로 (한 줄에 하나)<textarea value={role.writePaths.join("\n")} onChange={e => roleChange(role.key, { writePaths: e.target.value.split("\n") })} placeholder="발표준비/검토_청중눈.md" /></label>}</div>}
            {role.access === "plan" && <><label className="team-start-toggle"><input type="checkbox" checked={role.projectReadsOnly ?? false} onChange={e => roleChange(role.key, { projectReadsOnly: e.target.checked })} />파일 읽기 자동 허용은 프로젝트 안으로 제한</label>
              {plan.grant.tools.filter(tool => tool.startsWith("mcp:")).map(tool => <label className="team-start-toggle" key={tool}><input type="checkbox" checked={!role.excludedMcp?.includes(tool)} onChange={e => roleChange(role.key, { excludedMcp: e.target.checked ? role.excludedMcp?.filter(v => v !== tool) : [...role.excludedMcp ?? [], tool] })} />{tool.slice(4)} 자동 허용</label>)}</>}
            <label className="team-start-wide">이 팀원에게 남길 지시<textarea aria-label={field("개별 지시")} maxLength={1200} value={role.instructions} onChange={e => roleChange(role.key, { instructions: e.target.value })} /></label>
            {basis && <p className="team-start-note team-start-wide">{[basis.expertId ? "빌려온 전문가 · 이 팀에서만 적용" : "", basis.reads && "읽을 자료 · " + basis.reads, basis.skills.length && "계획한 스킬 · " + basis.skills.map(s => s.name).join(", ")].filter(Boolean).join(" / ")}</p>}
            {engine && (!engine.installed || engine.loggedIn === false) && <p className="team-start-note">이 PC에서 {PROVIDER_LABEL[role.provider]} {engine.installed ? "로그인" : "설치"} 확인이 필요합니다.</p>}
            <button type="button" className="text-button" onClick={() => change({ roles: draft.roles.filter((_, n) => n !== i) })}>이 팀원 제외</button>
          </div></details>;
      })}
      {draft.roles.length < 8 && <button type="button" className="button" onClick={() => change({ roles: [...draft.roles, { key: crypto.randomUUID(), source: null, name: "", provider: draft.roles[0]?.provider ?? "codex", duty: "", leaves: "", model: null, effort: null, instructions: "", access: "inherit", browser: true, writePaths: null }] })}>팀원 추가</button>}
      <details key={vacant >= 0 ? "vacant" : "assigned"} open={vacant >= 0 ? true : undefined}><summary>단계 담당 조정</summary>
        {plan.steps.map((step, i) => <label className="team-start-assign" key={step.seq}><span>{step.seq}단계 · {step.instruction}</span><select aria-label={step.seq + "단계 담당"} value={draft.roles.some(r => r.key === draft.assignments[i]) ? draft.assignments[i] : ""} onChange={e => assign(i, e.target.value)}><option value="">담당 선택</option>{draft.roles.map(r => <option key={r.key} value={r.key}>{r.name || "새 팀원"}</option>)}</select></label>)}</details>
      <label>팀 공통으로 남길 마지막 지시<textarea maxLength={2000} value={draft.instructions} onChange={e => change({ instructions: e.target.value })} /></label>
      {unanswered.length > 0 && <details><summary>답하지 않은 질문 {unanswered.length}개 · 추천안 적용</summary>{unanswered.map(q => <p key={q.id}>{q.text} — {q.recommended}</p>)}</details>}
      {edits.conflicts.map((c,i) => <div key={c.key + c.field} role="group" aria-label="판본 변경"><p>{c.label} · {fieldNames[c.field]}의 새 값 · {String(c.value ?? "기본값")}</p>{["내 편집 유지", "새 판 적용"].map((label,n) => <button key={label} type="button" className="button" onClick={() => {
        let next = draft;
        if (n) next = c.field === "assignment" ? { ...draft, assignments: draft.assignments.map((v,j) => j === Number(c.key) ? String(c.value) : v) } : { ...draft, roles: draft.roles.map(r => r.key === c.key ? { ...r, [c.field]: c.value } : r) };
        persist({ ...edits, draft: next, conflicts: edits.conflicts.filter((_,j) => j !== i) });
      }}>{label}</button>)}</div>)}
    </fieldset> : !message && <p role="status">작전지도를 불러오는 중…</p>}
    </div>
    <footer>{message || (draft && problem) ? <p role="status">{message || problem}</p> : null}
      <button type="button" className="button" disabled={busy} onClick={onClose}>작전지도로 돌아가기</button>
      <button type="button" className="button primary" disabled={busy || !draft || Boolean(problem)} onClick={() => void start()}>{busy ? "팀 구성 중…" : "이 구성으로 시작"}</button></footer>
  </dialog>, document.body);
}
