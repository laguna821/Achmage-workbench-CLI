import type { HwpStructure } from "../../../packages/contracts/src/hwp.ts";
import { runSave as save, type SaveEditorPort } from "../../../third_party/ieumoffice/hwp/save-flow.ts";
import { studioReport, type StudioReport } from "./hwp-structure-report.ts";

export { checkStalenessBeforeAction, isBackupBesideDocument, runSubmissionSave } from "../../../third_party/ieumoffice/hwp/save-flow.ts";
export type { SaveEditorPort } from "../../../third_party/ieumoffice/hwp/save-flow.ts";

/** Ieum lists live memos for HWPX. Workbench also needs them when Save As targets HWP,
 * so an intentional deletion is distinguishable from an export that lost a memo.
 * Keep upstream verification, tab repair and notifications.
 * With the memos goes the live document's structure (the save fingerprint compares the saved
 * bytes with it), counted right before the export. v0.13.7 replaced the editor's memo lock with its
 * document revision: a list, count or export is trusted only when the revision is the same before
 * and after it (upstream's exportHwpxWithMemos does the same for its memo list).
 */
const told = new Set<string>();
/** Once per page and reason: a save went without the live report (the gateway then compares with the export only). */
function noReport(why: string) {
  if (told.has(why)) return;
  told.add(why);
  console.warn(`Hangul save without the studio's structure report (${why}); the gateway compares the saved bytes with the editor's export only.`);
}

/** Once per page and reason: the report went, but the studio could not count its text (S1); the gateway compares the text where it can. */
function textUnchecked(why: string) {
  if (told.has(`text:${why}`)) return;
  told.add(`text:${why}`);
  console.warn(`Hangul save with the studio's structure report but without its text census (${why}); the gateway compares structure, and the text only where it can count both sides.`);
}

export function runSaveWith(report: () => StudioReport) {
  return async function runSave(...[editor, api, mode, automatic, options]: Parameters<typeof save>) {
    let snapshot: Awaited<ReturnType<SaveEditorPort["listMemos"]>> | undefined;
    let structure: HwpStructure | null = null;
    const revision = () => editor.documentRevision().catch(() => null);
    const count = () => {
      const taken = report();
      if ("why" in taken) { noReport(taken.why); return null; }
      if (taken.structure.textUnchecked) textUnchecked(taken.structure.textUnchecked);
      return taken.structure;
    };
    /** `export` with the structure (and for HWP the memo list) counted at the same revision, or none of them. */
    async function steady(exported: () => Promise<Uint8Array>, memos: boolean) {
      structure = null;
      const before = await revision();
      if (before === null) {
        if (memos) snapshot = null;
        noReport("the editor did not report its document revision");
        return exported();
      }
      const listed = memos ? await editor.listMemos().catch(() => null) : undefined;
      const counted = count();
      const bytes = await exported();
      if (before !== await revision()) {
        if (memos) snapshot = null;
        noReport("the document changed while it was exported");
        return bytes;
      }
      if (memos) snapshot = listed;
      structure = counted;
      return bytes;
    }
    return save({
      ...editor,
      exportHwpx: () => steady(() => editor.exportHwpx(), false),
      exportHwp: () => steady(() => editor.exportHwp(), true),
    }, {
      ...api,
      commitSave: (bytes, tabs, options) => api.commitSave(bytes, tabs, {
        ...(snapshot === undefined ? options : { ...options, memos: snapshot }),
        ...(structure ? { structure } : {}),
      }),
    }, mode, automatic, options);
  };
}

export const runSave = (...args: Parameters<typeof save>) => runSaveWith(studioReport)(...args);
