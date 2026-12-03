import { createHash } from "node:crypto";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Artifact, Session } from "@workbench/contracts";
import { PROVIDER_LABEL } from "@workbench/contracts";
import type { Span } from "./project-note.ts";
import { HttpError } from "./errors.ts";

export const markdownWords = (value: string) => value.replace(/\s+/g, " ").trim().replace(/([\\`*_{}\[\]<>#!|])/g, "\\$1");
export function noteFileLink(notePath: string, file: string) {
  const value = relative(dirname(notePath), file);
  return isAbsolute(value) ? pathToFileURL(file).href : value.split(sep).map((part) => encodeURIComponent(part).replace(/[()]/g, (c) => c === "(" ? "%28" : "%29")).join("/");
}

const START = "<!-- workbench:project-records -->";
const END = "<!-- /workbench:project-records -->";

/** A person-requested table of contents. The paired markers own only the lines between them. */
export function projectRecordSpan(text: string, notePath: string, documents: Artifact[], sessions: Session[]): Span {
  const flat = text.split(/\r?\n/);
  const lines = ["### 프로젝트의 산출물·대화·일지", "", "기록에서 확인 · Workbench에 등록된 판과 대화", "",
    ...documents.map((doc) => `- 산출물 [${markdownWords(doc.name)}](<${noteFileLink(notePath, doc.path)}>) · r${doc.revision}`),
    ...sessions.map((s) => `- 대화 [${markdownWords(s.purpose || PROVIDER_LABEL[s.provider])}](workbench://session/${encodeURIComponent(s.id)}) · ${PROVIDER_LABEL[s.provider]}`),
    ...(flat.some((row) => row.trim() === "## 업무일지") ? ["- [업무일지](#업무일지)"] : ["- 업무일지 · 아직 기록 없음"]),
  ];
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const signature = (body: string) => createHash("sha256").update(body).digest("hex");
  const rows = lines.join(nl);
  const index = [START, `<!-- sha256:${signature(rows)} -->`, rows, END].join(nl);
  const at = text.indexOf(START), end = text.indexOf(END);
  if (at < 0 && end < 0) return { start: text.length, end: text.length, replacement: `${text.endsWith("\n") ? nl : nl + nl}${index}${nl}` };
  if (at < 0 || end < at || text.indexOf(START, at + 1) >= 0 || text.indexOf(END, end + 1) >= 0 || !flat.includes(START) || !flat.includes(END)) {
    throw new HttpError(409, "records_changed", "노트의 기록 목차 경계가 바뀌었습니다. 원문을 확인해 주세요.");
  }
  const owned = text.slice(at + START.length + nl.length, end - nl.length);
  const boundary = owned.indexOf(nl);
  if (boundary < 0 || owned.slice(0, boundary) !== `<!-- sha256:${signature(owned.slice(boundary + nl.length))} -->`) {
    throw new HttpError(409, "records_edited", "기록 목차에 직접 고친 내용이 있어 보존했습니다. 노트 원문에서 확인해 주세요.");
  }
  return { start: at, end: end + END.length, replacement: index };
}
