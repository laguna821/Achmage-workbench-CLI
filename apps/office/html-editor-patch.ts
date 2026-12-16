import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));
function replace(code: string, before: string, after: string) {
  if (code.split(before).length !== 2) throw new Error(`HTML editor integration changed near ${before.slice(0, 80)}`);
  return code.replace(before, () => after);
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
      // v0.14.0 (6a47cb7) builds the source view hidden without its heavy extensions and adds them when it
      // is shown (a Compartment), so Workbench no longer defers the view itself. Its wrapping is still
      // unconditional: a compact one-line deck took 26.7 s to the first typed letter wrapped, 6 s unwrapped.
      // Inside the shown set only, wrap unless a line (base64 payloads excluded: upstream folds them) is long.
      if (id === `${renderer}/source/cm-setup.ts`) {
        return `import { htmlSourceWrapping } from ${JSON.stringify(local("./src/html-source.ts"))};\nimport { StateField as WorkbenchStateField } from '@codemirror/state';\n`
          + replace(code, "\n  EditorView.lineWrapping,\n", "\n  htmlSourceWrapping({ StateField: WorkbenchStateField, EditorView }),\n");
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
      code = replace(code, "(view === 'source' && canvasMode !== 'present') ||\n      pushedTextRef.current === text\n",
        "(view === 'source' && canvasMode !== 'present') ||\n      (queuedPreviewRef.current?.text ?? pushedTextRef.current) === text\n");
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
