// The installed HWP studio applies IeumOffice's studio patches in their published order,
// then Workbench's embedding and rendering adaptations. Each replacement must match exactly once.
import { IEUM_HWP_DIR } from './ieum-earlier-source.mjs'
const { applyPatch, patchTargets, STUDIO_PATCHES } = await import(new URL(`../${IEUM_HWP_DIR}/apps/hwp/scripts/rhwp-patches.mjs`, import.meta.url).href)

/** The 0.9.1 studio commit the build checks out (the engine's tag). */
export const STUDIO_COMMIT = '981ce66b4183b13c1a3b5907e04a8969c8c42034'

/** Workbench's own studio patches (no Ieum form), applied after Ieum's. */
export const WORKBENCH_STUDIO_PATCHES = {}

/**
 * `workbench-pdf-import-setting`: the
 * options dialog always offers "PDF 가져오기" (how an imported PDF is laid out), though the studio
 * opens no PDF when the engine has no PDF import (ours is built without it); the section is shown
 * only when the engine can import PDF, as the studio's open paths already decide.
 */
WORKBENCH_STUDIO_PATCHES['workbench-pdf-import-setting'] = {
  file: /[\\/]rhwp-studio[\\/]src[\\/]ui[\\/]options-dialog\.ts$/,
  edits: [
    {
      find: "import type { PdfImportLayout } from '@/core/pdf-import-layout';\n",
      replace: [
        "import type { PdfImportLayout } from '@/core/pdf-import-layout';",
        "import { HwpDocument as WorkbenchEngine } from '@wasm/rhwp.js';",
        "import { hasPdfImportCapability as workbenchPdfImport } from '@/core/pdf-import-capability';",
        '',
      ].join('\n'),
    },
    {
      find: '    panel.appendChild(this.createPdfImportSection());\n',
      replace: '    if (workbenchPdfImport(WorkbenchEngine)) panel.appendChild(this.createPdfImportSection());\n',
    },
    {
      // without the section there is no choice to keep (OK must still work)
      find: "    userSettings.setPdfImportLayout(this.pdfImportEditableRadio.checked ? 'editable' : 'fidelity');\n",
      replace: "    if (this.pdfImportEditableRadio) userSettings.setPdfImportLayout(this.pdfImportEditableRadio.checked ? 'editable' : 'fidelity');\n",
    },
  ],
}

/**
 * `workbench-canvas2d-only` + `workbench-no-canvaskit` (review M6, size): 0.9.1's studio can draw with
 * CanvasKit (Skia in WASM, 7.3 MB) when its URL asks for it (`?renderer=canvaskit|skia|auto`);
 * Workbench opens `studio/index.html?chrome=embed` and never asks. Every renderer request becomes
 * the default Canvas2D (an unknown one already did: upstream's own "unsupported renderer" path, which
 * warns and draws with Canvas2D), and the one dynamic import that pulled the CanvasKit renderer and
 * its WASM into the build is gone, so Rollup emits neither. The build checks the output
 * (unwantedStudioFiles, CANVASKIT_TRACES in scripts/build-hwp-studio.mjs).
 */
WORKBENCH_STUDIO_PATCHES['workbench-canvas2d-only'] = {
  file: /[\\/]rhwp-studio[\\/]src[\\/]view[\\/]render-backend\.ts$/,
  edits: [
    {
      find: [
        "  if (normalized === 'auto') {",
        "    return { backend: 'auto', source: 'url', requested: normalized };",
        '  }',
        "  if (normalized === 'canvaskit' || normalized === 'skia') {",
        "    return { backend: 'canvaskit', source: 'url', requested: normalized };",
        '  }',
        '',
      ].join('\n'),
      replace: '',
    },
  ],
}
WORKBENCH_STUDIO_PATCHES['workbench-no-canvaskit'] = {
  file: /[\\/]rhwp-studio[\\/]src[\\/]main\.ts$/,
  edits: [
    {
      find: [
        "        msg.textContent = 'CanvasKit 로딩 중...';",
        "        const { CanvasKitLayerRenderer } = await import('@/view/canvaskit-renderer');",
        '        return CanvasKitLayerRenderer.create(mode, surface, {',
        '          requirePreparedFontFamilies: true,',
        '        });',
      ].join('\n'),
      replace: "        throw new Error(`Workbench studio: no CanvasKit renderer (${mode}, ${surface})`);",
    },
  ],
}

/**
 * `workbench-status-pages`: after a document opens, the status line said "강의계획서.hwpx — 1페이지
 * (572.3ms)" — a developer's load time. A teacher reads "강의계획서.hwpx — 1쪽" ("쪽" as everywhere in
 * the app); the time is not shown (upstream does not log it elsewhere either).
 */
WORKBENCH_STUDIO_PATCHES['workbench-status-pages'] = {
  file: /[\\/]rhwp-studio[\\/]src[\\/]i18n[\\/]locales[\\/]ko\.ts$/,
  edits: [
    {
      find: '  "ui.sbMessage.filePages": "{p1} — {p2}페이지",\n  "ui.sbMessage.filePagesTimed": "{p1} — {p2}페이지 ({p3}ms)",\n',
      replace: '  "ui.sbMessage.filePages": "{p1} — {p2}쪽",\n  "ui.sbMessage.filePagesTimed": "{p1} — {p2}쪽",\n',
    },
  ],
}
/** Text that must not be in the built studio: the load time in the status line. */
export const STATUS_TIMING_TRACES = ['페이지 ({p3}ms)', '쪽 ({p3}ms)']

/**
 * Workbench owns file opening and review-preserving saves. The embedded studio offers Save, Save As,
 * PDF export, Print Preview and Print. The upstream submission copy requires a separate save route.
 */
WORKBENCH_STUDIO_PATCHES['workbench-file-menu'] = {
  file: /[\\/]studio-plugin[\\/]agent-plugin\.mjs$/,
  edits: [
    {
      find: "  { command: 'open', id: 'ext:ieum-open', shortcut: 'Ctrl+O' },\n",
      replace: '',
    },
    {
      // The gateway's Save As restores the source's review metadata; a stripped copy needs its own save route.
      find: "  { command: 'saveSubmission', id: 'ext:ieum-save-submission' },\n",
      replace: '',
    },
    {
      find: "  { command: 'importPdf', id: 'ext:ieum-import-pdf' },\n",
      replace: '',
    },
    {
      // v0.13.7's document-open password (암호) runs through the Electron main process (hwpApi.passwordStatus,
      // setOpenPassword); Workbench's Hangul bridge has no such channel, so the item would fail when chosen.
      find: "  { command: 'password', id: 'ext:ieum-open-password' },\n",
      replace: '',
    },
  ],
}

/** The patches the 0.9.1 studio build applies: Ieum's in Ieum's order, then Workbench's own. */
export const COMBINED_STUDIO_PATCHES = [...STUDIO_PATCHES, 'workbench-pdf-import-setting', 'workbench-canvas2d-only', 'workbench-no-canvaskit', 'workbench-status-pages', 'workbench-file-menu']

/**
 * What the built 0.9.1 studio must not carry (review M6): the CanvasKit renderer chunk and its WASM,
 * and upstream's root `rhwp.js` (another build's engine glue from rhwp-studio/public, never loaded;
 * the studio imports the engine through `@wasm`). Returns the offending paths (relative), [] if none.
 */
export function unwantedStudioFiles(paths) {
  return paths.filter((path) => {
    const name = path.split(/[\\/]/).pop()
    return path === 'rhwp.js' || /^canvaskit.*\.wasm$/.test(name) || /^canvaskit-renderer.*\.js$/.test(name)
  })
}
/** Text in the built JS that would load CanvasKit (a chunk name or its WASM). */
export const CANVASKIT_TRACES = ['canvaskit-renderer', 'canvaskit.wasm']

/** One patch to `code`: ours for 0.9.1 where we have one, otherwise Ieum's. */
export function applyStudioPatch(name, code) {
  const own = WORKBENCH_STUDIO_PATCHES[name]
  if (!own) return applyPatch(name, code)
  const eol = code.includes('\r\n') ? '\r\n' : '\n'
  let next = code
  for (const edit of own.edits) {
    const find = edit.find.replaceAll('\n', eol)
    const first = next.indexOf(find)
    if (first === -1 || next.indexOf(find, first + 1) !== -1) {
      throw new Error(`rhwp 0.9.1 studio patch ${name}: expected exactly one occurrence of the text to replace; the upstream source changed, review scripts/hwp-studio-patches.mjs`)
    }
    next = next.replace(find, () => edit.replace.replaceAll('\n', eol))
  }
  return next
}

/** Vite plugin applying COMBINED_STUDIO_PATCHES; the build fails if one never found its file. */
export function studioPatches() {
  const applied = new Set()
  return {
    name: 'workbench-rhwp-studio-patches-patches',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]
      let next = code
      for (const name of COMBINED_STUDIO_PATCHES) {
        if (!studioPatchTargets(name, file)) continue
        next = applyStudioPatch(name, next)
        applied.add(name)
      }
      return next === code ? null : { code: next, map: null }
    },
    buildEnd() {
      const missing = COMBINED_STUDIO_PATCHES.filter((name) => !applied.has(name))
      if (missing.length > 0) this.error(`rhwp 0.9.1 studio patches never applied: ${missing.join(', ')} (file not loaded)`)
    },
  }
}

/** Whether patch `name` is written against `file` (ours for 0.9.1 where we have one). */
export function studioPatchTargets(name, file) {
  return WORKBENCH_STUDIO_PATCHES[name] ? WORKBENCH_STUDIO_PATCHES[name].file.test(file) : patchTargets(name, file)
}
