import type { ArtifactRevision, ShelfPlace, ShelfReason } from "@workbench/contracts";
import type { BrowserEngineHooks } from "./browse.ts";

// 0.6.3 D: whether a document shows in 「문서」 or in 「AI 작업 산출물」, decided from stored records only (no model): the
// same records always give the same answer. The rules, first match wins (the 0.6.3 plan, D):
//   1. what a person brought or made (the first revision is the person's or an outside editor's), asked for with 「새 문서」,
//      or edited themselves → 문서;
//   2. a team's hand-over file, or a file in a work folder (`_work/`, …) → AI 작업 산출물, even when an answer names it;
//   3. what the AI handed over: a team step's result, or a file its answers name — from the request that made it on, in
//      the same conversation (an AI often hands a result over a turn later) → 문서;
//   4. no record to compare with (the conversation is gone, no request) → 문서 ("판별 근거 부족": never hidden without evidence);
//   5. anything else the AI made → AI 작업 산출물.

/**
 * What the records say about one document. `answers`: the conversation's answers from the request that made it on (the
 * text of every answer part), null without a record to compare with.
 */
export type ShelfEvidence = {
  firstAuthor: ArtifactRevision["author"] | null;
  personEdited: boolean;
  askedNew: boolean;
  answers: string | null;
  path: string;
  relPath: string;
  name: string;
  nameUnique: boolean;
  teamResult: boolean;
  handover: boolean;
};

const WORK_FOLDERS = new Set(["scratch", "tmp", "temp", "인계"]);

/** A file inside a work folder: a folder of its path starts with `_` or `.`, or is scratch / tmp / temp / 인계. */
export function inWorkFolder(relPath: string): boolean {
  const folders = relPath.split(/[\\/]+/).filter(Boolean).slice(0, -1);
  return folders.some((folder) => folder.startsWith("_") || folder.startsWith(".") || WORK_FOLDERS.has(folder.normalize("NFC").toLowerCase()));
}

const slash = (text: string) => text.replace(/\\/g, "/").normalize("NFC");

/** %XX sequences decoded where they are valid (a link's spaces), the rest of the text as written. */
function decoded(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/**
 * `name` stands on its own in `text`, not as part of a longer file name. Korean particles follow a name directly
 * ("report.md에"), so only Latin letters, digits, `_`, `-` (or a dot and more of them) right after it make it longer.
 */
function standsAlone(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text[at - 1] ?? "";
    const after = text[at + name.length] ?? "";
    const longer = /[A-Za-z0-9_\-]/.test(after) || (after === "." && /[A-Za-z0-9]/.test(text[at + name.length + 1] ?? ""));
    if (!/[\p{L}\p{N}_.\-/]/u.test(before) && !longer) return true;
  }
  return false;
}

/**
 * The answer names the file: its absolute path or (for a file in a folder) its path in the project, as written (either
 * slash, %20 for spaces); its bare name only when no other document of the project has that name.
 */
export function answerNames(answer: string, file: { path: string; relPath: string; name: string; nameUnique: boolean }): boolean {
  const text = slash(decoded(answer));
  const path = slash(file.path);
  const rel = slash(file.relPath);
  if (path && text.includes(path)) return true;
  if (rel.includes("/") && text.includes(rel)) return true;
  return file.nameUnique && standsAlone(text, file.name.normalize("NFC"));
}

/** Claude and Codex are told to end an answer with the files a person should look at (rule 3 reads it). */
export const RESULT_FILE_LINE = "사람이 볼 결과 파일은 답 끝에 경로로 적으세요.";

/** The other engine tools' hooks with that one line added for Claude and Codex (Gemini keeps its two lines). */
export function resultFileHooks(base: BrowserEngineHooks): BrowserEngineHooks {
  return {
    ...base,
    extraInstructions: (session) => {
      const text = base.extraInstructions?.(session) ?? null;
      if (session.provider === "gemini" || session.archivedAt) return text;
      return [text, RESULT_FILE_LINE].filter(Boolean).join("\n\n");
    },
  };
}

/** Where a document shows by the rules above, and why. */
export function shelfOf(evidence: ShelfEvidence): { place: ShelfPlace; reason: ShelfReason } {
  if (evidence.firstAuthor === "user" || evidence.firstAuthor === "external") return { place: "docs", reason: "person-made" };
  if (evidence.askedNew) return { place: "docs", reason: "asked-new" };
  if (evidence.personEdited) return { place: "docs", reason: "person-edited" };
  if (evidence.handover) return { place: "work", reason: "handover-doc" };
  if (inWorkFolder(evidence.relPath)) return { place: "work", reason: "work-folder" };
  if (evidence.teamResult) return { place: "docs", reason: "team-result" };
  if (evidence.answers === null) return { place: "docs", reason: "no-evidence" };
  if (answerNames(evidence.answers, evidence)) return { place: "docs", reason: "handed-over" };
  return { place: "work", reason: "not-handed-over" };
}
