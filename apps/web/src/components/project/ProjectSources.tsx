import { useEffect, useState } from "react";
import type { ProjectSourceDocument, ProjectSourcePin } from "@workbench/contracts";
import type { Api } from "../../api.ts";
import type { State } from "../../state.ts";

type Props = {
  api: Api; state: State; workId: string; openPin: ProjectSourcePin | null;
  clearPin: () => void;
  adopt: (source: ProjectSourcePin, judgment: ProjectSourcePin | null, reason: string, basis: string) => Promise<void>;
  hold: (reason: string) => Promise<void>;
};

export function ProjectSources({ api, state, workId, openPin, clearPin, adopt, hold }: Props) {
  const [open, setOpen] = useState(false);
  const [work, setWork] = useState("");
  const [artifact, setArtifact] = useState("");
  const [revision, setRevision] = useState<number>();
  const [line, setLine] = useState(0);
  const [query, setQuery] = useState("");
  const [decision, setDecision] = useState(0);
  const [reason, setReason] = useState("");
  const [basis, setBasis] = useState("record");
  const [source, setSource] = useState<ProjectSourceDocument | null>(null);
  const [note, setNote] = useState<ProjectSourceDocument | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const reset = () => { clearPin(); setBasis("record"); setOpen(false); setWork(""); setArtifact(""); setRevision(undefined); setReason(""); setDecision(0); setLine(0); setError(""); };

  useEffect(() => {
    if (!openPin) return;
    setOpen(true); setWork(openPin.workId); setArtifact(openPin.artifactId);
    setRevision(openPin.revision); setLine(openPin.line); setDecision(0); setReason("");
  }, [openPin]);
  useEffect(() => {
    let live = true;
    setSource(null); setNote(null); setError("");
    if (!open || !work) return;
    const endpoint = `/api/projects/${encodeURIComponent(work)}/source`;
    const query = new URLSearchParams({ artifactId: artifact });
    if (revision != null) query.set("revision", String(revision));
    const load = async () => {
      const found = await api.request<ProjectSourceDocument>("GET", `${endpoint}?${query}`);
      if (!live) return;
      setSource(found);
      if (!artifact || state.artifacts[artifact]?.role === "project-note" || state.works[work]?.expertHome) setNote(found);
      else {
        const project = await api.request<ProjectSourceDocument>("GET", endpoint).catch(() => null);
        if (live) setNote(project);
      }
    };
    void load().catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [api, work, artifact, revision, open, state.artifacts[artifact]?.role, state.works[work]?.expertHome]);

  const markdown = Object.values(state.artifacts).filter((doc) => doc.format === "markdown" && doc.role !== "project-note");
  const choices = Object.values(state.works).filter((entry) => entry.id !== workId && !entry.messengerHome && (!entry.expertHome || markdown.some((doc) => doc.workId === entry.id)));
  const docs = markdown.filter((doc) => doc.workId === work);
  const chooseWork = (id: string) => {
    setSource(null); setQuery(""); setWork(id);
    setArtifact(state.works[id]?.expertHome ? markdown.find((doc) => doc.workId === id)?.id ?? "" : "");
    setRevision(undefined); setLine(0); setDecision(0); setReason("");
  };
  const texts = source?.source.split(/\r?\n/) ?? [];
  const matching = texts.flatMap((text, i) => text.trim() && (!query || text.toLocaleLowerCase().includes(query.toLocaleLowerCase())) ? [i + 1] : []);
  const offered = [...new Set([...(line > 0 ? [line] : []), ...matching.slice(0, 80)])];
  const pin = (doc: ProjectSourceDocument, n: number) => ({ workId: doc.workId, artifactId: doc.artifactId, revision: doc.revision, line: n });
  const save = async (choice: "adopt" | "hold") => {
    if (!source || !reason.trim() || choice === "adopt" && !texts[line - 1]?.trim()) return;
    setSaving(true);
    try {
      if (choice === "hold") await hold(reason);
      else await adopt(pin(source, line), note && decision ? pin(note, decision) : null, reason, basis);
      reset();
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  };

  return <section className="pn-group pn-ruled" aria-label="다른 프로젝트의 근거">
    {!open ? <button type="button" className="link small" onClick={() => setOpen(true)}>다른 프로젝트의 원문과 판단 찾기</button> : <>
      <h3>다른 프로젝트의 원문과 판단</h3>
      <label>프로젝트 <select value={work} onChange={(e) => chooseWork(e.target.value)}><option value="">프로젝트 선택</option>
        {choices.map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
      {work && <label>원문 <select value={artifact} onChange={(e) => { setArtifact(e.target.value); setRevision(undefined); setLine(0); setDecision(0); }}>
        {!state.works[work]?.expertHome && <option value="">프로젝트 노트</option>}{artifact && !docs.some((doc) => doc.id === artifact) && <option value={artifact}>{source?.title ?? "저장한 원문"}</option>}
        {docs.map((doc) => <option key={doc.id} value={doc.id}>{doc.name}</option>)}</select></label>}
      {source && <>
        <label>사용한 판 <select value={source.revision} onChange={(e) => { setRevision(Number(e.target.value)); setLine(0); setDecision(0); }}>
          {source.revisions.map((num) => <option key={num} value={num}>r{num}</option>)}</select></label>
        <details open={Boolean(openPin)}><summary>{source.title} 원문 r{source.revision}</summary><pre style={{ whiteSpace: "pre-wrap", maxHeight: "22rem", overflow: "auto" }}>{source.source}</pre></details>
        <label>원문에서 찾기 <input value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <label>쓸 줄 <select value={line} onChange={(e) => setLine(Number(e.target.value))}><option value={0}>원문에서 줄 선택</option>
          {offered.map((n) => <option key={n} value={n}>{n} · {texts[n - 1]?.slice(0, 100)}</option>)}</select></label>
        {matching.length > 80 && <small>처음 80개 줄을 표시합니다. 검색어로 범위를 좁혀 주세요.</small>}
        {line > 0 && <blockquote>{texts[line - 1]}</blockquote>}
        <label>당시 판단 {note ? `· ${note.title} r${note.revision}` : ""} <select value={decision} onChange={(e) => setDecision(Number(e.target.value))}><option value={0}>아직 모름</option>
          {note?.decisions.map((item) => <option key={item.line} value={item.line + 1}>{item.text}</option>)}</select></label>
        <label>근거를 읽은 방식 <select value={basis} onChange={(e) => setBasis(e.target.value)}><option value="record">기록에서 확인</option><option value="interpretation">해석</option><option value="unknown">아직 모름</option></select></label>
        <label>채택하거나 보류하는 이유 <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} /></label>
        <button type="button" className="button small" disabled={saving || !line || !reason.trim() || workId === source.workId} onClick={() => void save("adopt")}>이 근거 채택</button>
        <button type="button" className="link small" disabled={saving || !reason.trim()} onClick={() => void save("hold")}>보류 이유만 남기기</button>
      </>}
      <button type="button" className="link small" disabled={saving} onClick={reset}>보류하고 닫기</button>
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}
