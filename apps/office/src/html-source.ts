import type { ChangeSet, StateField as StateFieldClass, Text } from "@codemirror/state";
import type { EditorView as EditorViewClass } from "@codemirror/view";
import { parseDocText, serializeDocText } from "../../../vendor/ieumoffice/apps/html/src/renderer/document/envelope.ts";

// CodeMirror measures wrapping for the entire viewport. Leave ordinary documents wrapped.
const MAX_WRAPPED_COLUMNS = 8192;
// IeumOffice v0.14 folds a data URL's payload into a badge (cm-perf.ts, payloads of 256+ characters),
// so a line that is long only because of inline pictures still wraps cheaply.
const BASE64_PAYLOAD = /;base64,[A-Za-z0-9+/=]{256,}/g;

function tooLong(line: string) {
  return line.length > MAX_WRAPPED_COLUMNS && line.replace(BASE64_PAYLOAD, ";base64,").length > MAX_WRAPPED_COLUMNS;
}

export function wrapHtmlSource(doc: Text) {
  if (doc.length <= MAX_WRAPPED_COLUMNS) return true;
  for (const line of doc.iterLines()) if (tooLong(line)) return false;
  return true;
}

function changedLinesFit(doc: Text, changes: ChangeSet) {
  let fits = true;
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    for (let n = doc.lineAt(fromB).number, last = doc.lineAt(toB).number; fits && n <= last; n++) {
      if (tooLong(doc.line(n).text)) fits = false;
    }
  });
  return fits;
}

/**
 * Wrapping for the shown source view, in place of EditorView.lineWrapping. A wrapped document rechecks only
 * the lines an edit touched; an unwrapped one rechecks the whole text (it may have lost its long line).
 * The CodeMirror classes come from the caller (the vendored cm-setup.ts) so that one instance is used.
 */
export function htmlSourceWrapping({ StateField, EditorView }: { StateField: typeof StateFieldClass; EditorView: typeof EditorViewClass }) {
  return StateField.define<boolean>({
    create: (state) => wrapHtmlSource(state.doc),
    update: (wrapped, tr) => !tr.docChanged ? wrapped : wrapped ? changedLinesFit(tr.state.doc, tr.changes) : wrapHtmlSource(tr.state.doc),
    provide: (field) => EditorView.contentAttributes.from(field, (wrapped): Record<string, string> => wrapped ? { class: "cm-lineWrapping" } : {}),
  });
}

/** Keep mixed EOLs when the renderer reports the same document it opened. */
export function authoredHtmlSource(raw: string) {
  const editorCopy = raw.includes("\r") ? serializeDocText(parseDocText(raw)) : raw;
  return (serialized: string) => serialized === editorCopy ? raw : serialized;
}
