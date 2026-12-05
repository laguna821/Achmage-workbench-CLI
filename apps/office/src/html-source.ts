import type { Text } from "@codemirror/state";
import { parseDocText, serializeDocText } from "../../../vendor/ieumoffice/apps/html/src/renderer/document/envelope.ts";

// CodeMirror measures wrapping for the entire viewport. Leave ordinary documents wrapped.
const MAX_WRAPPED_COLUMNS = 8192;

export function wrapHtmlSource(doc: Text) {
  if (doc.length <= MAX_WRAPPED_COLUMNS) return true;
  for (const line of doc.iterLines()) if (line.length > MAX_WRAPPED_COLUMNS) return false;
  return true;
}

/** Keep mixed EOLs when the renderer reports the same document it opened. */
export function authoredHtmlSource(raw: string) {
  const editorCopy = raw.includes("\r") ? serializeDocText(parseDocText(raw)) : raw;
  return (serialized: string) => serialized === editorCopy ? raw : serialized;
}
