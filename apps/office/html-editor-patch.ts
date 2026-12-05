import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
function replace(code: string, before: string, after: string) {
  if (code.split(before).length !== 2) throw new Error(`HTML editor integration changed near ${before.slice(0, 80)}`);
  return code.replace(before, () => after);
}

function sourceEditor(code: string) {
  code = replace(code, "  initialText: string", "  visible: boolean\n  initialText: string");
  code = replace(code, "  { initialText, onChange,", "  { visible, initialText, onChange,");
  code = replace(code, "  useEffect(() => {\n    const host = hostRef.current\n    if (!host) return",
    "  const ensureView = () => {\n    if (viewRef.current) return viewRef.current\n    const host = hostRef.current\n    if (!host) return null");
  code = replace(code, `    return () => {
      view.destroy()
      viewRef.current = null
      findTargetRef.current = null
    }
    // the document is seeded once; later external replacements go through setDoc
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])`, `    return view
  }
  useLayoutEffect(() => { if (visible) ensureView() }, [visible])
  useLayoutEffect(() => () => {
    viewRef.current?.destroy()
    viewRef.current = null
    findTargetRef.current = null
  }, [])`);
  for (const method of ["replaceDoc(text, highlight)", "applyPatches(patches, highlight)", "revealRange(from, to, focus = true)"]) {
    code = replace(code, `    ${method} {\n      const view = viewRef.current`, `    ${method} {\n      const view = ensureView()`);
  }
  code = replace(code, "focus: () => viewRef.current?.focus()", "focus: () => ensureView()?.focus()");
  return replace(code, "findTarget: () => findTargetRef.current", "findTarget: () => { ensureView(); return findTargetRef.current }");
}

export function htmlEditor(ieum: string): Plugin {
  const renderer = `${ieum}/apps/html/src/renderer`;
  return {
    name: "workbench-html-editor", enforce: "pre",
    load(id) {
      if (id !== `${renderer}/preview/inspector.js?raw`) return null;
      const inspector = readFileSync(`${renderer}/preview/inspector.js`, "utf8");
      const capture = readFileSync(local("./html-slide-capture.js"), "utf8");
      const result = replace(inspector, "  let slideQueue = Promise.resolve()", capture + "\n  let slideQueue = Promise.resolve()");
      return `export default ${JSON.stringify(result)}`;
    },
    transform(code, id) {
      if (id === `${renderer}/source/SourceEditor.tsx`) return sourceEditor(code);
      if (id === `${renderer}/source/cm-setup.ts`) {
        return `import { wrapHtmlSource } from ${JSON.stringify(local("./src/html-source.ts"))};\n`
          + replace(code, "    EditorView.lineWrapping,",
            "    EditorView.contentAttributes.compute(['doc'], state => wrapHtmlSource(state.doc) ? { class: 'cm-lineWrapping' } : {}),");
      }
      if (id === `${renderer}/preview/SlideRail.tsx`) {
        return `import { useI18n } from '../i18n/locale'
import { WorkbenchSlideRail } from ${JSON.stringify(local("./src/html-slide-rail.tsx"))}
export function SlideRail(props) {
  const { t } = useI18n()
  return <WorkbenchSlideRail {...props} label={t('slideThumbs')} slideLabel={i => t('slideThumbGo', { n: i + 1 })} />
}`;
      }
      if (id !== `${renderer}/App.tsx`) return null;
      code = replace(code, "                ref={editorRef}", "                ref={editorRef}\n                visible={view !== 'preview' && canvasMode !== 'present'}");
      code = replace(code, "                  version={servedVersion}", "                  version={servedVersion}\n                  assetVersion={assetVersion}");
      const pushed = "  const pushedTextRef = useRef<string | null>(null)";
      code = replace(code, pushed, pushed + "\n  const queuedPreviewRef = useRef<{ text: string } | null>(null)");
      code = replace(code, "if (pushedTextRef.current === nextText) return", `if ((queuedPreviewRef.current?.text ?? pushedTextRef.current) === nextText) return
      const request = { text: nextText }
      queuedPreviewRef.current = request`);
      const upload = "      await window.htmlApi.updatePreview(instrumentForPreview(nextText, map, inspectorSource))";
      code = replace(code, upload, `      try {
  ${upload}
      } catch (error) {
        if (queuedPreviewRef.current === request) queuedPreviewRef.current = null
        throw error
      }`);
      code = replace(code, "      pushedTextRef.current = nextText", `      pushedTextRef.current = nextText
      if (queuedPreviewRef.current !== request) return
      queuedPreviewRef.current = null`);
      code = replace(code, "status !== 'ready' || pushedTextRef.current === text", "status !== 'ready' || (queuedPreviewRef.current?.text ?? pushedTextRef.current) === text");
      const nonce = "  const [previewNonce, setPreviewNonce] = useState(0)";
      code = replace(code, nonce, nonce + `
  const [assetVersion, setAssetVersion] = useState(0)
  useEffect(() => {
    if (!previewUrl) return
    return watchHtmlPreviewAssets(previewUrl, () => {
      setAssetVersion(v => v + 1)
      setPreviewNonce(n => n + 1)
    })
  }, [previewUrl, previewNonce])`);
      return `import { watchHtmlPreviewAssets } from ${JSON.stringify(local("./src/html-preview-assets.ts"))};\n` + code;
    },
  };
}
