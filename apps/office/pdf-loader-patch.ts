/** Add only the runtime/setup boundary; the original OCR/search/markup UI stays intact. */
export function patchPdfLoader(code: string, module: string) {
  const replace = (before: string, after: string) => {
    if (code.split(before).length !== 2) throw new Error(`Original PDF OCR integration boundary changed: ${before}`);
    code = code.replace(before, after);
  };
  const button = '<span className="ribbon-tabs-spacer" />';
  replace(button, `<PdfLoaderButton onRecognize={doc && sizes.length === doc.numPages ? startOcrPass : undefined} />\n          ${button}`);
  replace("pageText={async (origIdx) => (doc ? readPageText(doc, origIdx) : '')}",
    "pageText={async (origIdx) => ocrPages.get(origIdx)?.entry.text ?? (doc ? readPageText(doc, origIdx) : '')}");
  const start = "  const startOcrPass = useCallback(() => {\n    if (!doc) return\n";
  replace(start, start + "    ocrAbortRef.current?.abort()\n");
  // The upstream pass keeps the last in-flight result on user cancellation. A replacement
  // pass or document must never inherit that result, even if the host has already read it.
  const page = "          onPage: (origIdx, data) => {\n";
  replace(page, page + "            if (ocrAbortRef.current !== controller) return\n");
  return `import { PdfLoaderButton } from ${JSON.stringify(module)};\n${code}`;
}
