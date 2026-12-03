import { useEffect, useState } from "react";
import { EXPORT_NAMES_LINE, NEVER_IN_BUNDLE, type ExportPreview } from "@workbench/contracts";
import type { Api } from "../api.ts";
import { saveBlobAs } from "../mobile-platform.ts";
import { errorLine } from "../team/team-api.ts";
import { handonApi, inDesktop, pickSave, sizeWords } from "./handon-api.ts";
import "./handon.css";

// 건네기 — the summary before the one press (0.5.8 unit 55b, E2). The person sees exactly what goes in (each part with its
// size), what is left out and why, the names or e-mails the exported fields carry, and — when the secret scan found
// something — where, with no key to press until that text is changed. One press writes EXACTLY the previewed file where
// the person chooses (the desktop's save dialog; a browser's download). Workbench uploads and sends nothing.

export type ExportSubject = { kind: "team"; workId: string } | { kind: "expert"; expertId: string };

export function ExportSheet({ api, subject, onClose, onToast }: { api: Api; subject: ExportSubject; onClose: () => void; onToast?: (line: string) => void }) {
  const [preview, setPreview] = useState<ExportPreview | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const calls = handonApi(api);
  useEffect(() => {
    let live = true;
    calls.exportPreview(subject).then((answer) => { if (live) setPreview(answer); }, (reason) => { if (live) setLine(errorLine(reason, "건넬 것을 만들지 못했습니다.")); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, subject.kind, subject.kind === "team" ? subject.workId : subject.expertId]);
  const save = () => {
    if (!preview?.token) return;
    setBusy(true); setLine(null);
    void (async () => {
      if (inDesktop(api)) {
        const path = await pickSave("건네기 — 파일로 저장", preview.fileName, { name: "건네기 묶음(zip)", extensions: ["zip"] });
        if (!path) return;
        const saved = await calls.exportSave(preview.token!, path);
        onToast?.(`저장했습니다: ${saved.path}`);
      } else {
        const file = await calls.exportBytes(preview.token!);
        if (file.status !== 200) throw new Error("파일을 받지 못했습니다. 다시 열어 주세요.");
        saveBlobAs(new Blob([file.body], { type: "application/zip" }), preview.fileName);
        onToast?.("내려받았습니다.");
      }
      onClose();
    })().catch((reason) => setLine(errorLine(reason, "저장하지 못했습니다."))).finally(() => setBusy(false));
  };
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()} onKeyDown={(event) => event.key === "Escape" && onClose()}>
      <div className="nav-dialog handon-sheet" role="dialog" aria-modal="true" aria-label="건네기" data-handon-export="">
        <h2 className="handon-title">건네기{preview ? ` · ${preview.title}` : ""}</h2>
        <p className="handon-lead">파일 하나로 만듭니다. 받는 사람은 Workbench 없이도 안의 글(Markdown)을 읽을 수 있습니다. Workbench는 이 파일을 어디에도 보내지 않습니다 — 저장한 파일을 직접 건네세요.</p>
        {!preview ? <p className="team-quiet-line" role="status">{line ?? "만드는 중입니다…"}</p> : (
          <div className="handon-scroll">
            {preview.blocked.length ? (
              <div className="handon-block" role="alert" data-export-blocked="">
                <strong>저장할 수 없습니다 — 비밀 값이 들어 있습니다</strong>
                <ul>{preview.blocked.map((entry) => <li key={`${entry.where}:${entry.what}`}>{entry.where}: {entry.what}</li>)}</ul>
                <p className="team-muted">이 글을 고친 뒤 다시 열어 주세요. 비밀 값은 빼고 건넵니다(몰래 지우지 않습니다).</p>
              </div>
            ) : null}
            <h3 className="handon-h">들어가는 것 · {sizeWords(preview.bytes)}</h3>
            <ul className="handon-parts" data-export-parts="">
              {preview.parts.map((part) => <li key={part.path}><span className="handon-part-name">{part.path}</span><span className="team-muted">{part.label}</span><span className="handon-size">{sizeWords(part.bytes)}</span></li>)}
            </ul>
            {preview.contents.length ? <details className="handon-details" data-export-contents="">
              <summary>건네는 파일 내용 읽기</summary>
              <p className="team-muted">{EXPORT_NAMES_LINE}</p>
              {preview.contents.map((content, index) => <section key={preview.parts[index]?.path ?? index}>
                <h4>{preview.parts[index]?.path}</h4><pre className="handon-md">{content}</pre>
              </section>)}
            </details> : null}
            {preview.shown.length ? (
              <>
                <h3 className="handon-h">함께 가는 이름 · 메일</h3>
                <ul className="handon-list" data-export-shown="">{preview.shown.map((entry) => <li key={`${entry.what}:${entry.where}`}>{entry.what} — {entry.where}에 적혀 있습니다</li>)}</ul>
              </>
            ) : null}
            <h3 className="handon-h">빠지는 것</h3>
            <ul className="handon-list" data-export-left-out="">
              {preview.leftOut.map((entry, index) => <li key={`${entry.what}:${index}`}><strong>{entry.what}</strong> — {entry.why}</li>)}
              {NEVER_IN_BUNDLE.filter((entry) => !preview.leftOut.some((left) => left.what === entry.what)).map((entry) => <li key={entry.what} className="team-muted">{entry.what} — {entry.why}</li>)}
            </ul>
          </div>
        )}
        {preview && line ? <p className="team-line" role="alert">{line}</p> : null}
        <div className="handon-keys">
          <button type="button" className="text-button" onClick={onClose}>닫기</button>
          {preview?.token ? <button type="button" className="button primary" data-export-save="" disabled={busy} onClick={save}>{busy ? "저장하는 중…" : "파일로 저장"}</button> : null}
        </div>
      </div>
    </div>
  );
}
