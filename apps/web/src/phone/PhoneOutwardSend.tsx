import { useEffect, useState } from "react";
import { PHONE_WORDS, type PersonCard } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { Icon } from "../components/Icon.tsx";
import { copyText } from "../imagegen.ts";
import "./phone.css";

// 0.5.8 54c — after 「내가 보낸다」 on the phone screen: what the phone itself can do with the draft, found out, never
// pretended. Workbench sends nothing. The phone's mail app opens with the draft filled in (the gateway's mailto link);
// body and head are copied; the phone's share sheet takes the attachments only when this browser says it can share files
// (navigator.canShare) and each file's bytes, read from the project's document, still hash to what the draft named.
// A file that holds what looks like a stored secret never leaves the PC (as in the messengers). Anything else: where it is.

type Handed = NonNullable<PersonCard["outward"]>;
type Ready = { name: string; file: File };
type Kept = { name: string; why: string };

async function sha256(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A type the share sheet may know (it decides itself through canShare; an unknown one is simply not shared). */
const TYPES: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", txt: "text/plain", md: "text/plain", csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", hwpx: "application/hwp+zip", hwp: "application/x-hwp" };
export const typeOf = (name: string) => TYPES[name.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** Whether this browser can hand files to the phone's share sheet (detected, never assumed). */
export function canShareFiles(files: File[]): boolean {
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { canShare?: (data: ShareData) => boolean }) : null;
  if (!nav || typeof nav.share !== "function" || typeof nav.canShare !== "function" || !files.length) return false;
  try { return nav.canShare({ files }); } catch { return false; }
}

export function PhoneOutwardSend({ api, state, card }: { api: Api; state: State; card: Pick<PersonCard, "kind" | "outward" | "subject"> }) {
  const handed: Handed | null = card.kind === "outward" && card.outward?.phase === "handed" ? card.outward : null;
  const [ready, setReady] = useState<Ready[]>([]);
  const [kept, setKept] = useState<Kept[]>([]);
  const [reading, setReading] = useState(true);
  const [said, setSaid] = useState<string | null>(null);
  const workId = card.subject.workId;
  const key = handed ? `${handed.draftId}:${handed.revision}:${handed.files.map((file) => file.sha256).join(",")}` : "";
  useEffect(() => {
    if (!handed) return;
    let live = true;
    setReading(true);
    void (async () => {
      const okFiles: Ready[] = [], keptFiles: Kept[] = [];
      for (const file of handed.files) {
        if (file.secret) { keptFiles.push({ name: file.name, why: "저장해 둔 비밀처럼 보이는 글이 들어 있어 휴대폰으로 가져오지 않습니다. PC에서 확인하고 붙이세요." }); continue; }
        const doc = Object.values(state.artifacts).find((entry) => entry.workId === workId && entry.name === file.name && !entry.removed);
        if (!doc) { keptFiles.push({ name: file.name, why: "프로젝트 문서 목록에 없는 파일이라 휴대폰에서 읽을 수 없습니다. PC의 프로젝트 폴더에 있습니다." }); continue; }
        try {
          const bytes = await api.raw(doc.id);
          if (file.sha256 && (await sha256(bytes)) !== file.sha256) { keptFiles.push({ name: file.name, why: "초안을 올린 뒤 파일이 바뀌어 붙이지 않습니다. PC에서 확인해 주세요." }); continue; }
          okFiles.push({ name: file.name, file: new File([bytes], file.name, { type: typeOf(file.name) }) });
        } catch { keptFiles.push({ name: file.name, why: "휴대폰으로 가져오지 못했습니다. PC의 프로젝트 폴더에 있습니다." }); }
      }
      if (live) { setReady(okFiles); setKept(keptFiles); setReading(false); }
    })();
    return () => { live = false; };
    // The draft revision and its files' hashes name what is handed; the artifacts are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  if (!handed) return null;
  const files = ready.map((entry) => entry.file);
  const shareFiles = !reading && canShareFiles(files);
  const text = [handed.head, handed.body].filter(Boolean).join("\n\n");
  const share = () => {
    const nav = navigator as Navigator & { share: (data: ShareData) => Promise<void> };
    void nav.share({ text, files }).then(() => setSaid("공유했습니다. 보낸 뒤 「보냈음」을 눌러 주세요."), (reason: Error) => setSaid(reason?.name === "AbortError" ? "공유를 닫았습니다." : "공유하지 못했습니다. 본문을 복사해 쓰세요."));
  };
  return (
    <div className="outward-send phone-outward" data-outward-send="" data-phone-outward="">
      {handed.mailto ? (
        <button type="button" className="button" data-outward-key="mail" onClick={() => { window.location.href = handed.mailto!; setSaid("메일 앱을 열었습니다. 보낸 뒤 「보냈음」을 눌러 주세요."); }}>
          <Icon name="send" size={15} /> {PHONE_WORDS.mailOpen}
        </button>
      ) : null}
      {shareFiles ? <button type="button" className="button" data-outward-key="share" onClick={share}><Icon name="external" size={15} /> {PHONE_WORDS.shareFiles} ({ready.length})</button> : null}
      <button type="button" className="button" data-outward-key="body" onClick={() => { void copyText(handed.body).then(() => setSaid("본문을 복사했습니다.")); }}><Icon name="copy" size={15} /> {PHONE_WORDS.bodyCopy}</button>
      <button type="button" className="button" data-outward-key="head" onClick={() => { void copyText(handed.head).then(() => setSaid("받는 사람 · 제목을 복사했습니다.")); }}>받는 사람 · 제목 복사</button>
      {handed.files.length ? (
        <p className="team-quiet-line" data-phone-outward-files="">
          {reading ? "첨부를 확인하는 중입니다."
            : shareFiles ? `메일 앱에는 첨부가 붙지 않습니다. 첨부 ${ready.length}개는 「${PHONE_WORDS.shareFiles}」로 보낼 수 있습니다(초안이 가리킨 그대로인지 확인함).`
            : ready.length ? `이 브라우저는 파일을 공유하지 못합니다. 첨부(${ready.map((entry) => `「${entry.name}」`).join(", ")})는 PC의 프로젝트 폴더에 있습니다. PC에서 붙여 보내 주세요.`
            : "메일 앱에는 첨부가 붙지 않습니다."}
        </p>
      ) : null}
      {kept.map((entry) => <p key={entry.name} className="team-quiet-line" role="note" data-phone-outward-kept="">첨부 「{entry.name}」: {entry.why}</p>)}
      {said ? <p className="team-quiet-line" role="status">{said}</p> : null}
    </div>
  );
}
