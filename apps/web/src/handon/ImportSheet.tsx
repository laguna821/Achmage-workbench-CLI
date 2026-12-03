import { useEffect, useRef, useState } from "react";
import { BUNDLE_KIND_LABEL, BUNDLE_LIMITS, PROVIDER_LABEL, ROLE_NOTE_WARNING, type ImportAccepted, type ImportPreview, type Received } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { errorLine, teamApi } from "../team/team-api.ts";
import { fileBase64, handonApi, sizeWords } from "./handon-api.ts";
import "./handon.css";

// 받기 (0.5.8 unit 55b, E2). One act: choose the file → the preview → 「들이기」. The bundle is DATA: the gateway parses it
// strictly and runs, installs, enables and approves nothing. The preview shows the method as it will be used, EVERY role
// note in full (it will instruct an engine: read it), what this machine lacks in plain words, and the command lines a rule
// step would run. 「들이기」 keeps the file as received and makes:
//   a team   → a proposal; the sheet then shows its plan with the 허락 범위 this PC would give it, and 「승인하고 팀 만들기」
//              (the 0.5.7 approval, bound to the shown revision — the receiver's own grant, made by their own approval);
//   an expert → the expert, in its own place, with the role note shown (no mission, so no grant).

type Stage = { kind: "pick" } | { kind: "preview"; preview: ImportPreview } | { kind: "accepted"; title: string; accepted: ImportAccepted } | { kind: "approved"; title: string };

export function ImportSheet({ api, resume, onClose, onOpenWork, onToast }: { api: Api; /** A team received earlier and not approved yet: open at its approval. */ resume?: Received | null; onClose: () => void; onOpenWork?: (workId: string) => void; onToast?: (line: string) => void }) {
  const [stage, setStage] = useState<Stage>({ kind: "pick" });
  useEffect(() => {
    if (!resume?.proposalId) return;
    let live = true;
    teamApi(api).proposal(resume.proposalId).then((view) => {
      const current = view.proposal.revisions.at(-1);
      if (!live || !current) return;
      setStage({ kind: "accepted", title: resume.title, accepted: { received: resume, proposalId: resume.proposalId, hash: current.hash, plan: view.plan, readiness: view.readiness, expertId: null, homeWorkId: null } });
    }, (reason) => { if (live) setLine(errorLine(reason, "받은 계획을 읽지 못했습니다.")); });
    return () => { live = false; };
  }, [api, resume]);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  const calls = handonApi(api);
  const run = (work: () => Promise<void>, fallback: string) => { setBusy(true); setLine(null); void work().catch((reason) => setLine(errorLine(reason, fallback))).finally(() => setBusy(false)); };
  const picked = (file: File | undefined) => {
    if (!file) return;
    run(async () => setStage({ kind: "preview", preview: await calls.importPreview(await fileBase64(file, BUNDLE_LIMITS.fileBytes)) }), "파일을 읽지 못했습니다.");
  };
  const accept = (preview: ImportPreview) => run(async () => {
    const accepted = await calls.importAccept(preview.token);
    if (accepted.expertId) { onToast?.(`전문가 「${preview.title}」를 들였습니다.`); if (accepted.homeWorkId) onOpenWork?.(accepted.homeWorkId); onClose(); return; }
    setStage({ kind: "accepted", title: preview.title, accepted });
  }, "들이지 못했습니다.");
  const approve = (accepted: ImportAccepted, title: string) => run(async () => {
    const answer = await teamApi(api).approve(accepted.proposalId!, accepted.hash!, false);
    if (answer.provisionProblem) { setLine(answer.provisionProblem); return; }
    setStage({ kind: "approved", title });
    if (answer.provision?.workId) onOpenWork?.(answer.provision.workId);
  }, "승인하지 못했습니다.");
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog handon-sheet" role="dialog" aria-modal="true" aria-label="건네받은 묶음 들이기" data-handon-import={stage.kind}>
        <h2 className="handon-title">건네받은 묶음 들이기{stage.kind === "preview" ? ` · ${stage.preview.title}` : stage.kind === "accepted" ? ` · ${stage.title}` : ""}</h2>
        {stage.kind === "pick" ? (
          <>
            <p className="handon-lead">받은 파일(.zip)을 고르면 안에 든 것을 먼저 보여 드립니다. 고르기만 해서는 아무것도 들어오지 않습니다.</p>
            <input ref={input} type="file" accept=".zip,application/zip" className="handon-file" aria-label="묶음 파일 고르기" data-import-file="" onChange={(event) => picked(event.target.files?.[0])} />
            {busy ? <p className="team-quiet-line" role="status">읽는 중입니다…</p> : null}
          </>
        ) : stage.kind === "preview" ? (
          <Preview preview={stage.preview} />
        ) : stage.kind === "accepted" ? (
          <div className="handon-scroll">
            <p className="handon-lead">제안으로 들였습니다. 아래 계획과 허락 범위로 승인하면 이 PC에 새 프로젝트와 팀이 생깁니다. 첫 일은 「무엇을 맡길까요」에 한 줄을 쓰면 시작합니다.</p>
            <pre className="handon-md" data-import-plan="">{stage.accepted.plan ?? ""}</pre>
            {stage.accepted.readiness.some((item) => !item.ok) ? (
              <ul className="handon-list" data-import-readiness="">{stage.accepted.readiness.filter((item) => !item.ok).map((item) => <li key={item.id}><strong>{item.label}</strong> — {item.detail ?? ""}{item.fix ? ` · ${item.fix}` : ""}</li>)}</ul>
            ) : null}
          </div>
        ) : (
          <p className="handon-lead" role="status" data-import-done="">「{stage.title}」 팀을 만들었습니다. 프로젝트에서 「무엇을 맡길까요」에 한 줄을 쓰면 일이 시작합니다.</p>
        )}
        {line ? <p className="team-line" role="alert">{line}</p> : null}
        <div className="handon-keys">
          <button type="button" className="text-button" onClick={onClose}>{stage.kind === "approved" ? "닫기" : "그만두기"}</button>
          {stage.kind === "preview" ? <button type="button" className="button primary" data-import-accept="" disabled={busy} onClick={() => accept(stage.preview)}>{busy ? "들이는 중…" : "들이기"}</button> : null}
          {stage.kind === "accepted" ? <button type="button" className="button primary" data-import-approve="" disabled={busy || !stage.accepted.hash} onClick={() => approve(stage.accepted, stage.title)}>{busy ? "만드는 중…" : "승인하고 팀 만들기"}</button> : null}
        </div>
      </div>
    </div>
  );
}

function Preview({ preview }: { preview: ImportPreview }) {
  return (
    <div className="handon-scroll" data-import-preview={preview.kind}>
      <p className="handon-lead">{BUNDLE_KIND_LABEL[preview.kind]} · {sizeWords(preview.bytes)}. {preview.notes.join(" ")}</p>
      <h3 className="handon-h">역할 노트 {preview.roleNotes.length}개 — {ROLE_NOTE_WARNING}</h3>
      {preview.roleNotes.map((note) => (
        <section key={note.name} className="handon-role" aria-label={`역할 노트 ${note.name}`} data-role-note={note.name}>
          <span className="handon-role-head">「{note.name}」{note.provider ? ` · ${PROVIDER_LABEL[note.provider]}` : ""}</span>
          <pre className="handon-md">{note.text}</pre>
        </section>
      ))}
      {preview.steps.length ? <>
        <h3 className="handon-h">팀원이 수행할 단계</h3>
        <ol className="handon-list" data-import-steps="">{preview.steps.map((step) => (
          <li key={step.seq}><strong>{step.seq}단계 · {step.role}</strong><pre className="handon-md">{step.text}</pre></li>
        ))}</ol>
      </> : null}
      <h3 className="handon-h">이 PC에 있어야 하는 것</h3>
      <ul className="handon-needs" data-import-needs="">
        {preview.needs.map((need, index) => <li key={`${need.name}:${index}`} data-ok={need.ok ? "yes" : "no"}><span className="handon-need-mark" aria-hidden="true">{need.ok ? "✓" : "!"}</span><strong>{need.name}</strong> — {need.words}</li>)}
      </ul>
      {preview.commands.length ? (
        <>
          <h3 className="handon-h">계획에 적힌 명령</h3>
          <ul className="handon-list" data-import-commands="">{preview.commands.map((command) => <li key={command}><code>{command}</code></li>)}</ul>
          <p className="team-muted">실행이 필요할 때 이 PC의 허락 범위로 판단합니다. 필요한 명령은 직접 확인해 허용하세요.</p>
        </>
      ) : null}
      <details className="handon-details">
        <summary>방법 전부 읽기(받은 글)</summary>
        <pre className="handon-md" data-import-main="">{preview.main}</pre>
      </details>
    </div>
  );
}
