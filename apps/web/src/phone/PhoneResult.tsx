import { useState } from "react";
import type { DocFormat } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { typeOf } from "./PhoneOutwardSend.tsx";

// 0.5.8 54c — a run's result on the phone screen, said plainly: what the phone shows when the name is tapped (the read
// view the phone already has: Markdown / text as text, PDF and pictures as they are, Hangul · Word · PowerPoint as page
// pictures, read only), and — for the forms a phone app opens better — the file itself (its recorded bytes, downloaded
// through the device channel), to open in the phone's own app. Nothing here changes the result.

export const PHONE_RESULT_LINE: Partial<Record<DocFormat, string>> = {
  markdown: "이름을 누르면 휴대폰에서 글로 읽습니다.",
  text: "이름을 누르면 휴대폰에서 글로 읽습니다.",
  html: "이름을 누르면 휴대폰에서 읽습니다.",
  pdf: "이름을 누르면 휴대폰에서 쪽으로 읽습니다.",
  hwpx: "휴대폰에서는 쪽 그림으로 읽기만 합니다(고치기는 PC). 한글 앱으로 열려면 「파일 받기」를 누르세요.",
  hwp: "휴대폰에서는 쪽 그림으로 읽기만 합니다(고치기는 PC). 한글 앱으로 열려면 「파일 받기」를 누르세요.",
  docx: "휴대폰에서는 쪽 그림으로 읽기만 합니다(고치기는 PC). Word 앱으로 열려면 「파일 받기」를 누르세요.",
  pptx: "휴대폰에서는 쪽 그림으로 읽기만 합니다(고치기는 PC). PowerPoint 앱으로 열려면 「파일 받기」를 누르세요.",
  xlsx: "휴대폰에서는 시트의 글만 읽습니다. Excel 앱으로 열려면 「파일 받기」를 누르세요.",
};
const DOWNLOAD = new Set<DocFormat>(["hwpx", "hwp", "docx", "pptx", "xlsx", "pdf"]);

export function PhoneResultLine({ api, state, artifactId, name }: { api: Api; state: State; artifactId: string; name: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const doc = state.artifacts[artifactId];
  const format = doc?.format;
  const line = format ? PHONE_RESULT_LINE[format] : null;
  if (!line && !(format && DOWNLOAD.has(format))) return null;
  const download = () => {
    setBusy(true); setSaid(null);
    void api.raw(artifactId).then((bytes) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: typeOf(name) }));
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = name; anchor.rel = "noopener";
      document.body.append(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSaid("파일을 받았습니다. 휴대폰의 내려받기에서 여세요.");
    }, () => setSaid("파일을 받지 못했습니다. PC에서 여세요.")).finally(() => setBusy(false));
  };
  return (
    <span className="result-phone" data-result-phone={format}>
      {line ? <span className="team-muted">{line}</span> : null}
      {format && DOWNLOAD.has(format) ? <button type="button" className="text-button small" data-result-download="" disabled={busy} onClick={download}>{busy ? "받는 중…" : "파일 받기"}</button> : null}
      {said ? <span className="team-muted" role="status">{said}</span> : null}
    </span>
  );
}
