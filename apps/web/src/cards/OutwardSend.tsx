import { useState } from "react";
import type { PersonCard } from "@workbench/contracts";
import { Icon } from "../components/Icon.tsx";
import { copyText } from "../imagegen.ts";

// 0.5.8 53b: what the person is handed after 「내가 보낸다」 — quiet keys beside the outward card (not choices: nothing here
// decides or sends). Workbench never sends mail or posts: the mail app opens with the draft filled in (a mailto link,
// when the gateway made one), the body and the head are copied, the attachments are shown in the file manager (the
// gateway's own copies of exactly what the draft named). The person sends from their own program, then presses 「보냈음」.

const inDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Opens only a mailto link (anything else is refused here, whatever the card holds). */
export async function openMail(url: string) {
  if (!/^mailto:/i.test(url)) return;
  if (inDesktop()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.location.href = url;
}

export async function revealFile(path: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

export function OutwardSend({ card }: { card: Pick<PersonCard, "kind" | "outward"> }) {
  const [said, setSaid] = useState<string | null>(null);
  const handed = card.kind === "outward" && card.outward?.phase === "handed" ? card.outward : null;
  if (!handed) return null;
  const done = (line: string) => () => setSaid(line);
  return (
    <span className="outward-send" data-outward-send="">
      {handed.mailto ? (
        <button type="button" className="text-button small" data-outward-key="mail" title="메일 앱에서 받는 사람 · 제목 · 본문이 채워진 새 메일을 엽니다. 보내기는 메일 앱에서 직접 누릅니다."
          onClick={() => { void openMail(handed.mailto!).then(done("메일 앱에서 열었습니다. 보낸 뒤 「보냈음」을 눌러 주세요."), () => setSaid("메일 앱을 열지 못했습니다. 본문을 복사해 쓰세요.")); }}>
          <Icon name="send" size={13} /> 메일 앱에서 열기
        </button>
      ) : null}
      <button type="button" className="text-button small" data-outward-key="body" onClick={() => { void copyText(handed.body).then(done("본문을 복사했습니다.")); }}><Icon name="copy" size={13} /> 본문 복사</button>
      <button type="button" className="text-button small" data-outward-key="head" onClick={() => { void copyText(handed.head).then(done("받는 사람 · 제목을 복사했습니다.")); }}>받는 사람 · 제목 복사</button>
      {handed.files.map((file) => (inDesktop() ? (
        <button key={file.path} type="button" className="text-button small" data-outward-key="file" title={`${file.name}: 초안이 가리킨 그대로의 사본`} onClick={() => { void revealFile(file.path).then(done(`「${file.name}」을 폴더에서 보여 줍니다.`), () => setSaid("폴더를 열지 못했습니다.")); }}>
          <Icon name="folderOpen" size={13} /> {file.name} 폴더에서 보기
        </button>
      ) : <span key={file.path} className="team-quiet-line" data-outward-key="file">첨부 「{file.name}」(PC 앱에서 폴더로 열 수 있습니다)</span>))}
      {/* review F1: a file holding what looks like a stored secret keeps its warning beside its key (never sent to a messenger) */}
      {handed.files.filter((file) => file.warning).map((file) => <span key={`w:${file.path}`} className="team-quiet-line" role="note" data-outward-warning="">{file.warning}</span>)}
      {said ? <span className="team-quiet-line" role="status"> {said}</span> : null}
    </span>
  );
}
