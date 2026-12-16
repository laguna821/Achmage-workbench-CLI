import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { htmlEditor } from "./html-editor-patch.ts";
import { defineConfig, type Alias, type Plugin } from "vite";
import { collectModules, thirdPartyNotices } from "./notices.ts";
import { patchPdfHistory } from "./pdf-history-patch.ts";
import { patchPdfCopy } from "./pdf-copy-patch.ts";
import { patchPdfImageExport } from "./pdf-image-export-patch.ts";
import { patchPdfLoader } from "./pdf-loader-patch.ts";
import { patchPdfTools } from "./pdf-tools-patch.ts";
import { patchOfficeSkillConversation } from "./skill-conversation-patch.ts";
import { patchOfficeExecution } from "./execution-patch.ts";
import { patchHangulOffer } from "./hwp-offer-patch.ts";
import { templateFonts } from "./template-fonts-build.ts";
import { koreanCopy } from "./korean-copy-plugin.ts";
import { foldOtherAiConnections } from "./settings-fold-patch.ts";
import { IEUM_DRIVE_DIR, IEUM_HWP_DIR } from "../../scripts/ieum-earlier-source.mjs";

// IeumOffice's editor screens, built from vendor/ieumoffice (scripts/fetch-ieum.sh) and served on
// the editors' own origin at /office/. The editors are used unchanged:
//   docs   — the Word editor runs in the page; a bridge (src/docs.ts) stands in for its preload.
//   slides — the screen and preload run in the page; the editing code written for Electron's main
//            process runs in the page's worker, with Workbench's platform (src/platform) wherever
//            it asks Electron or Node for something (files, windows, dialogs, fonts).
//   sheets — the same, and its Rust xlsx engine runs in the worker as WebAssembly
//            (native/build-xlsx-wasm.sh) instead of a separate process.
// The editors resolve their own packages from the vendored node_modules.
// Vite resolves importer symlinks. Match platform adapters against that same path.
const ieum = realpathSync(fileURLToPath(new URL("../../vendor/ieumoffice", import.meta.url)));
if (!existsSync(`${ieum}/node_modules`)) throw new Error("vendor/ieumoffice is missing: run scripts/fetch-ieum.sh first");
const packages = `${ieum}/packages`;
// The Hangul page (hwp.html) and the settings page's Google Drive parts build from an earlier checkout
// until they move (the switches: scripts/ieum-earlier-source.mjs). What they import from upstream
// resolves inside that checkout.
const checkoutOf = (dir: string) => {
  const root = realpathSync(fileURLToPath(new URL(`../../${dir}`, import.meta.url)));
  if (!existsSync(`${root}/node_modules`)) throw new Error(`${dir} is missing: run scripts/fetch-ieum.sh first`);
  return root;
};
const ieumHwp = checkoutOf(IEUM_HWP_DIR), ieumDrive = checkoutOf(IEUM_DRIVE_DIR);
const hwpLegacy = ieumHwp !== ieum;
const earlier = [...new Set([ieumHwp, ieumDrive])].filter((root) => root !== ieum);
/** The upstream checkout a module belongs to (patches pass it on as their root). */
const rootOf = (id: string) => earlier.find((root) => id.startsWith(`${root}/`)) ?? ieum;
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const slidesMain = `${ieum}/apps/slides/src/main/`;
const sheetsMain = `${ieum}/apps/sheets/src/main/`;

/** Workspace packages read from source (as IeumOffice's own builds do); subpaths before bare names. */
const aliases: Alias[] = [
  { find: /^@ieum\//, replacement: `${ieum}/` },
  // Workbench-owned React components must share the pinned editors' React instance.
  { find: "react", replacement: `${ieum}/node_modules/react` },
  { find: "react-dom", replacement: `${ieum}/node_modules/react-dom` },
  ...[
    ["@genoffice/docx-engine/lazy-media", "docx-engine/src/lazy-media.ts"],
    ["@genoffice/docx-engine/zip-splice", "docx-engine/src/zip-splice.ts"],
    ["@genoffice/docx-engine/metafile", "docx-engine/src/metafile.ts"],
    ["@genoffice/docx-engine/math", "docx-engine/src/math.ts"],
    ["@genoffice/docx-engine", "docx-engine/src/index.ts"],
    ["@genoffice/odt-engine", "odt-engine/src/index.ts"],
    ["@genoffice/pptx-engine/table-grid", "pptx-engine/src/table-grid.ts"],
    ["@genoffice/pptx-engine/identity", "pptx-engine/src/identity.ts"],
    ["@genoffice/pptx-engine/named-action", "pptx-engine/src/named-action.ts"],
    ["@genoffice/pptx-engine/custgeom", "pptx-engine/src/custgeom.ts"],
    ["@genoffice/pptx-engine/background-promote", "pptx-engine/src/background-promote.ts"],
    ["@genoffice/pptx-engine/model3d", "pptx-engine/src/model3d.ts"],
    ["@genoffice/pptx-engine/chart-workbook", "pptx-engine/src/chart-workbook.ts"],
    ["@genoffice/pptx-engine", "pptx-engine/src/index.ts"],
    ["@genoffice/pptx-ops/op-docs", "pptx-ops/src/op-docs.ts"],
    ["@genoffice/pptx-ops/font-size", "pptx-ops/src/font-size.ts"],
    ["@genoffice/pptx-ops", "pptx-ops/src/index.ts"],
    ["@genoffice/pptx-render/preset-geometry", "pptx-render/src/preset-geometry.ts"],
    ["@genoffice/pptx-render", "pptx-render/src/index.ts"],
    ["@genoffice/pipelines/slides/layout-audit", "pipelines/src/slides/layout-audit.ts"],
    ["@genoffice/pipelines/slides/templates", "pipelines/src/slides/templates/index.ts"],
    ["@genoffice/i18n", "i18n/src/index.ts"],
  ].map(([find, path]) => ({ find: new RegExp(`^${find!.replace(/[/.]/g, "\\$&")}$`), replacement: `${packages}/${path}` })),
  // Our own modules use these from the vendored tree too.
  { find: /^opentype\.js$/, replacement: `${ieum}/node_modules/opentype.js/dist/opentype.mjs` },
];

/**
 * Where the slides editing code (written for Electron's main process) asks Electron or Node for
 * something, Workbench's platform answers. AI and persistent selection/style data live in the
 * document-scoped host bridge; editing and template covers stay here in the worker.
 */
function workbenchPlatform(): Plugin {
  const platform = (file: string) => here(`./src/platform/${file}`);
  const BY_NAME: Record<string, string> = {
    electron: platform("electron.ts"),
    "node:fs": platform("fs.ts"),
    fs: platform("fs.ts"),
    "node:fs/promises": platform("fs-promises.ts"),
    "fs/promises": platform("fs-promises.ts"),
    "node:path": platform("node.ts"),
    path: platform("node.ts"),
    "node:crypto": platform("node.ts"),
    crypto: platform("node.ts"),
    "node:zlib": platform("node.ts"),
    zlib: platform("node.ts"),
    "node:os": platform("node.ts"),
    os: platform("node.ts"),
    "node:child_process": platform("node.ts"),
    "node:stream/promises": platform("node.ts"),
    "node:url": platform("node.ts"),
    "node:http": platform("unused.ts"),
    undici: platform("unused.ts"),
    "@genoffice/ai-provider": platform("unused.ts"),
    "@genoffice/ai-provider/codex-app-server": platform("unused.ts"),
    "@genoffice/ai-provider/subscription": platform("unused.ts"),
    "@genoffice/ai-search": platform("unused.ts"),
    "@genoffice/file-parse": platform("unused.ts"),
    "@genoffice/ui/ai-subscription-login-window": platform("unused.ts"),
    "@genoffice/project-store": platform("unused.ts"),
    "@genoffice/pipelines/slides": here("./src/slides/pipelines.ts"),
    "@genoffice/font-metrics": platform("unused.ts"),
    "@genoffice/electron-utils": platform("electron-utils.ts"),
    "@genoffice/electron-utils/atomic-write": platform("electron-utils.ts"),
    "@genoffice/electron-utils/office-encryption": platform("electron-utils.ts"),
    // 고급 인쇄's Electron print and pdfium worker thread (v0.13.0), like pdf-export / print-window below.
    "@genoffice/electron-utils/print-arranged": platform("unused.ts"),
    // v0.14: the main process's proxy for its own fetch. The original builds a node:net BlockList when it loads,
    // which a page's worker does not have: with it in the bundle the slides and sheets workers died at their start.
    "@genoffice/electron-utils/proxy-dispatcher": platform("electron-utils.ts"),
  };
  // Modules of the slides main code Workbench replaces, by their path relative to it.
  const LOCAL: Record<string, string> = {
    "./fonts": here("./src/slides/fonts.ts"),
    "./tiff-decode": platform("unused.ts"),
    "./shaped-metrics": platform("unused.ts"),
    "./font-store": platform("unused.ts"),
    ...Object.fromEntries(
      [
        "ai-ipc",
        "attachments-ipc",
        "generate-handoff-ipc",
        "generated-page-temp",
        "pdf-export",
        "presenter-show",
        "print-window",
        "seed-deck",
        "seed-queue",
        "template-fonts",
        "template-selection-ipc",
      ].map((name) => [`./${name}`, platform("unused.ts")]),
    ),
  };
  // And of the sheets main code: its AI runs, PDF export, template fonts, legacy .xls conversion,
  // and the engine process client (the engine runs here as WebAssembly).
  const SHEETS_LOCAL: Record<string, string> = {
    "./ai-run": platform("unused.ts"),
    "./pdf-export": platform("unused.ts"),
    "./template-fonts": platform("unused.ts"),
    "./legacy-import": platform("unused.ts"),
    "./print-layout": platform("unused.ts"),
    "./xlsx-sidecar-client": here("./src/sheets/engine-client.ts"),
  };
  return {
    name: "workbench-platform",
    enforce: "pre",
    resolveId(source, importer) {
      if (BY_NAME[source]) return BY_NAME[source];
      // Vite would put an empty module in its place without a word, and whatever is made from it when the importer
      // loads (`new BlockList()`) stops the whole editor: the importer needs a platform stand-in above.
      if (source === "node:net" || source === "net") this.error(`${source} reached the editors' build from ${importer}: map its importer to a platform stand-in (BY_NAME)`);
      if (importer?.startsWith(slidesMain) && LOCAL[source]) return LOCAL[source];
      if (importer?.startsWith(sheetsMain) && SHEETS_LOCAL[source]) return SHEETS_LOCAL[source];
      // The engine's streamed save writes through Node streams; the main code gets one that writes the working copy.
      if (importer?.startsWith(slidesMain) && source === `${packages}/pptx-engine/src/index.ts`) return here("./src/slides/engine.ts");
      return null;
    },
  };
}

/**
 * An earlier checkout's modules stay inside it: the Hangul page's entry (`@ieum/apps/hwp/…`) goes to the
 * Hangul checkout, and every path into the main checkout that a module of an earlier checkout asks for
 * (the workspace-package aliases above) goes to the same file in that module's checkout. React stays the
 * one shared instance (same version in both).
 */
function earlierCheckouts(): Plugin {
  const shared = [`${ieum}/node_modules/react/`, `${ieum}/node_modules/react-dom/`];
  return {
    name: "workbench-earlier-checkouts", enforce: "pre",
    resolveId(source, importer) {
      if (source.startsWith("@ieum-drive/")) return this.resolve(`${ieumDrive}/${source.slice("@ieum-drive/".length)}`, importer, { skipSelf: true });
      if (!earlier.length || !source.startsWith(`${ieum}/`)) return null;
      const from = importer && rootOf(importer) !== ieum && !shared.some((dir) => source.startsWith(dir) || `${source}/` === dir) ? rootOf(importer) : null;
      const root = from ?? (hwpLegacy && source.startsWith(`${ieum}/apps/hwp/`) ? ieumHwp : null);
      if (!root) return null;
      return this.resolve(root + source.slice(ieum.length), importer, { skipSelf: true });
    },
  };
}

/** The page side of the slides editor: its preload's Electron imports go to the page's transport. */
function pagePlatform(): Plugin {
  return {
    name: "workbench-page-platform",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "./save-flow" && importer === `${ieumHwp}/apps/hwp/src/renderer/App.tsx`) return here("./src/hwp-save.ts");
      if (source === "node:zlib" && importer?.startsWith(`${packages}/html2docx/`)) return here("./src/platform/node.ts");
      if (source === "@genoffice/pdf-structure" && (importer?.includes("/apps/epub/") || importer?.includes("/packages/epub-engine/"))) return `${ieum}/apps/epub/src/renderer/translate/pdf-structure-browser.ts`;
      return source === "electron" ? here("./src/platform/electron-renderer.ts") : null;
    },
  };
}

/** Reuse the original advanced panes without mounting the unrelated shell settings dialog. */
function originalSettingsPanes(): Plugin {
  return {
    name: "workbench-original-settings-panes", enforce: "pre",
    transform(code, id) {
      if (id === `${ieum}/apps/shell/src/renderer/src/KbAskPanel.tsx`) {
        const marker = "  /** the narrowed run is over:";
        if (code.split(marker).length !== 2) this.error("Original KB refresh boundary changed; review its corpus refresh adapter");
        return code.replace(marker, `  useEffect(() => {
    let alive = true;
    const refresh = () => {
      refreshGroups();
      // Refresh the empty-state/count without changing an active run's corpus.
      void window.aiOffice.kbList().then(files => { if (alive) setCorpusCount(files.length); }).catch(() => {});
    };
    window.addEventListener('workbench:knowledge-corpus-changed', refresh);
    return () => { alive = false; window.removeEventListener('workbench:knowledge-corpus-changed', refresh); };
  }, []);\n\n` + marker);
      }
      if (id === `${ieum}/apps/shell/src/renderer/src/SettingsAiSection.tsx`) {
        try { return foldOtherAiConnections(code); } catch (error) { this.error(error instanceof Error ? error.message : String(error)); }
      }
      if (id !== `${ieum}/apps/shell/src/renderer/src/SettingsModal.tsx`) return null;
      for (const name of ["AiModelPane", "AiMediaPane"]) {
        const marker = `function ${name}(`;
        if (code.split(marker).length !== 2) this.error("Original AI settings panes changed; review their export adapter");
        code = code.replace(marker, `export ${marker}`);
      }
      // The original normalizer trims every name keystroke, eating an internal
      // space before the next character is typed. Keep the input draft intact;
      // writeAiSettings still performs the original normalization on save.
      const rename = "setSettings(upsertCustomEndpoint(settings, { ...endpoint, name }))";
      if (code.split(rename).length !== 2) this.error("Original endpoint naming changed; review its draft adapter");
      code = code.replace(rename, "setSettings({ ...settings, customEndpoints: (settings.customEndpoints ?? []).map((item) => item.id === endpoint.id ? { ...item, name } : item) })");
      return code;
    },
  };
}

/** Keep the pinned original panel/editor. Replace only its session boundaries. */
function originalOfficeConversation(): Plugin {
  return {
    name: "workbench-office-conversation", enforce: "pre",
    transform(code, id) {
      const root = rootOf(id), legacy = root !== ieum;
      const adapted = patchOfficeExecution(patchOfficeSkillConversation(patchHangulOffer(code, id, root), id, root), id, root, here("./src/execution-adapter.ts"));
      const skillChanged = adapted !== code;
      code = adapted;
      if (["docs", "slides", "sheets", "hwp", "html", "mindmap", "epub"].some((app) => id === `${root}/apps/${app}/src/renderer/ai/files-skill.ts`)) {
        const boundary = /(export function createFilesSkill\([\s\S]*?\): AgentSkill \{)/;
        if (!boundary.test(code)) this.error("Original attachment factory changed: review the Workbench reference adapter");
        return `import { bindOfficeFiles } from ${JSON.stringify(here("./src/office-references.ts"))};\n` + code.replace(boundary, "$1\n  getAttachments = bindOfficeFiles(getAttachments);");
      }
      if (id.endsWith("/@univerjs/sheets-ui/lib/es/index.js")) {
        // A selection update defaults focus to the cell editor. In WebKit this
        // also runs while the AI composer or an original dialog receives input,
        // sending the rest into a cell. Keep selection/layout updates without
        // taking keyboard input away from a dialog or an editable outside the grid.
        const marker = "if (!this._editorService.getFocusEditor()) {";
        if (code.split(marker).length !== 2) this.error("Univer cell-focus boundary changed: review the Office input adapter");
        return code.replace(marker, `const workbenchFocused = document.activeElement;
        const workbenchKeepsFocus = workbenchFocused instanceof HTMLElement && (
          workbenchFocused.closest('[role="dialog"], .dialog-backdrop') ||
          !workbenchFocused.closest('#univer-container') && workbenchFocused.matches('input, textarea, select, [contenteditable="true"]')
        );
        if (!this._editorService.getFocusEditor() && !workbenchKeepsFocus) {`);
      }
      if (id === `${ieum}/apps/sheets/src/renderer/App.tsx`) {
        // Sheets keeps the AI state next to Univer. Changing a conversation must
        // reset that state and re-read history without replacing the workbook.
        for (const marker of ["new AgentLoop({", "  function handleNewChat(): void {", "  }, [workbookFile?.sessionId])", "  // Split panes: fallback focus reporting", "  // ── project-store: resolve chatId and load history", "    const raw = localStorage.getItem(CHAT_STORAGE_KEY)"]) {
          if (code.split(marker).length !== 2) this.error("Original Sheets AI owner changed: review the Workbench conversation adapter");
        }
        code = code.replace("new AgentLoop({", "new WorkbenchAgentLoop({")
          .replace("  // Split panes: fallback focus reporting", "  const wbConversation = wbUseStore(window.workbenchOfficeAi.subscribe, window.workbenchOfficeAi.snapshot);\n  // Split panes: fallback focus reporting")
          .replace("  function handleNewChat(): void {", "  function handleNewChat(): void {\n    void window.workbenchOfficeAi.newSession().catch((error) => window.alert(error.message));\n  }\n\n  function resetWorkbenchChat(): void {")
          .replace("  // ── project-store: resolve chatId and load history", "  useEffect(() => {\n    resetWorkbenchChat();\n    chatContinuesRef.current = false;\n    return () => agentLoopRef.current?.reset();\n  }, [wbConversation]);\n\n  // ── project-store: resolve chatId and load history")
          .replace("  }, [workbookFile?.sessionId])", "  }, [workbookFile?.sessionId, wbConversation])")
          // An old local transcript needs the explicit migration path. The
          // original fire-and-forget mirror must not delete it after a no-op.
          .replace("    const raw = localStorage.getItem(CHAT_STORAGE_KEY)", "    return; // Preserve legacy storage until Workbench's migration records it.\n    const raw = localStorage.getItem(CHAT_STORAGE_KEY)");
        return `import { WorkbenchAgentLoop } from ${JSON.stringify(here("./src/office-agent.ts"))};\nimport { useSyncExternalStore as wbUseStore } from 'react';\n${code}`;
      }
      const app = ["docs", "slides", "hwp", "pdf", "markdown", "html", "mindmap", "epub"].find((name) => id === `${root}/apps/${name}/src/renderer/ai/AiPanel.tsx`);
      if (!app) return skillChanged ? code : null;
      if (app === "slides") {
        const thumb = "function ImageThumb({ url, title }: { url: string; title?: string }) {";
        const search = "const isImageSearch = /image_search|";
        const urls = "const IMAGE_URL_RE = /https?:";
        for (const marker of [thumb, search, urls]) if (code.split(marker).length !== 2) this.error("Original Slides image previews changed: review the generated-image adapter");
        code = code.replace(thumb, thumb.replace("ImageThumb", "OriginalImageThumb"))
          .replace(search, "const isImageSearch = /generate_image|image_search|")
          .replace(urls, "const IMAGE_URL_RE = /(?:https?|file):");
        code = `import { GeneratedImageThumb } from ${JSON.stringify(here("./src/slides/generated-image.tsx"))};\n${code}\nfunction ImageThumb(props) { return wbCreateElement(/^file:/.test(props.url) ? GeneratedImageThumb : OriginalImageThumb, props); }\n`;
      }
      if (app === "hwp") {
        // The original HWP history mapper (v0.13.0: the module-level chatEntryOf, used for a stored
        // document chat and a project chat alike) omits attachment cards. Restore the authoritative
        // metadata just as the other original panels do.
        const marker = "function chatEntryOf(message: StoredEntry): ChatEntry {\n  return {\n    role: message.role,\n    text: message.text,\n    restored: true,\n    ...(message.tools";
        if (code.split(marker).length !== 2) this.error("Original HWP attachment history changed: review the Workbench history adapter");
        code = code.replace(marker, "function chatEntryOf(message: StoredEntry & { attachments?: { path?: string; name: string; ext?: string; sizeBytes?: number }[] }): ChatEntry {\n  return {\n    role: message.role,\n    text: message.text,\n    restored: true,\n    attachments: message.attachments?.filter((a) => a.path).map((a) => ({ path: a.path, name: a.name, ext: a.ext ?? '', sizeBytes: a.sizeBytes ?? 0 })),\n    ...(message.tools");
      }
      // "New chat" (every caller: the button, the project panel, keys) is one function in each panel:
      // `newChat` in Word and PowerPoint, `startNewChat` in PDF, Markdown and Hangul, `newChat` with a return type
      // in HTML, mind map and EPUB. Hangul (v0.13.0): `startNewChat` is the button and the project panel's
      // onNewChat; it calls `resetConversation()`, which opening a stored chat also calls, so the boundary is
      // `startNewChat`, not the reset (opening a chat must not start a new Workbench session).
      const boundary = app === "docs" || app === "slides" ? "  const newChat = () => {"
        : app === "pdf" || app === "markdown" || app === "hwp" ? "  const startNewChat = (): void => {"
        : "  const newChat = (): void => {";
      // v0.14.0 memoizes the HTML panel (b4fd2ce): `export const AiPanel = memo(function AiPanel(`.
      const panelExport = app === "docs" ? "export const AiPanel = memo(AiPanelInner)" : app === "html" ? "export const AiPanel = memo(function AiPanel(" : "export function AiPanel(";
      const panelOriginal = app === "docs" ? "const OriginalAiPanel = memo(AiPanelInner)" : app === "html" ? "const OriginalAiPanel = memo(function AiPanel(" : "function OriginalAiPanel(";
      for (const marker of [panelExport, "new AgentLoop", boundary]) {
        if (code.split(marker).length !== 2) this.error(`Original ${app} AI panel changed: review the Workbench conversation adapter`);
      }
      // Intercept before the original handler clears UI/queues. The authoritative
      // session switch cancels and awaits the old turn, then remounts only its panel.
      const handler = code.indexOf(boundary);
      if (handler < 0) this.error(`Original ${app} new-chat handler changed`);
      const start = handler + boundary.length;
      code = code.slice(0, start) + "\n    void window.workbenchOfficeAi.newSession().catch((error) => window.alert(error.message));\n    return;" + code.slice(start);
      code = code.replace(panelExport, panelOriginal).replace("new AgentLoop", "new WorkbenchAgentLoop");
      // A panel of an earlier checkout would run over its own checkout's agent core (WorkbenchAgentLoop.over);
      // since the Hangul page moved to the main pin (unit hwp13) no panel does.
      const loop = legacy
        ? `import { WorkbenchAgentLoop as WbLoopOverMain } from ${JSON.stringify(here("./src/office-agent.ts"))};\nimport { AgentLoop as WbOriginalLoop } from ${JSON.stringify(`${root}/packages/agent-core/src/loop.ts`)};\nconst WorkbenchAgentLoop = WbLoopOverMain.over(WbOriginalLoop);`
        : `import { WorkbenchAgentLoop } from ${JSON.stringify(here("./src/office-agent.ts"))};`;
      return `${loop}\nimport { createElement as wbCreateElement, useSyncExternalStore as wbUseStore } from 'react';\n${code}\nexport function AiPanel(props) {\n  const bridge = window.workbenchOfficeAi;\n  const key = wbUseStore(bridge.subscribe, bridge.snapshot);\n  return wbCreateElement(OriginalAiPanel, { ...props, key });\n}\n`;
    },
  };
}

/** Electron's preview push was synchronous IPC. HTTP must finish before a frame reload. */
function textEditorPlatform(): Plugin {
  return {
    name: "workbench-text-editors",
    enforce: "pre",
    transform(code, id) {
      if (id === `${ieum}/apps/markdown/src/renderer/App.tsx`) {
        const marker = "  const extensions = useMemo(() => {";
        if (!code.includes(marker) || !code.includes("const jumpToWikiFragment = useCallback")) this.error("Markdown wiki lifecycle changed: review retained-tab navigation");
        return `import { onWikiActivation } from ${JSON.stringify(here("./src/wiki.ts"))};\n` + code.replace(marker,
          "  useEffect(() => onWikiActivation(() => { const path = filePathRef.current; if (path) jumpToWikiFragment(path); }), [jumpToWikiFragment]);\n\n" + marker);
      }
      if (id === `${ieum}/apps/markdown/src/renderer/editor/wikilink.ts`) {
        const marker = "export function wikiFragmentPosition(doc: PmNode, fragment: string): number | null {";
        if (!code.includes(marker)) this.error("Markdown wiki fragment parser changed: review block navigation");
        return `import { wikiBlockPosition } from ${JSON.stringify(here("./src/wiki.ts"))};\n` + code.replace(marker, marker + "\n  if (fragment.trim().startsWith('^')) return wikiBlockPosition(doc, fragment);");
      }
      if (id === `${ieum}/apps/epub/src/renderer/components/ChapterFrame.tsx`) {
        const before = '      sandbox="allow-same-origin"';
        if (code.split(before).length !== 2 || !code.includes("srcDoc={props.html}")) this.error("EPUB frame changed: review WebKit event compatibility and mandatory chapter CSP");
        return `import { epubFrameSandbox } from ${JSON.stringify(here("../../packages/contracts/src/epub.ts"))};\n` + code.replace(before, "      sandbox={epubFrameSandbox(navigator.userAgent)}");
      }
      if (id === `${ieum}/apps/epub/src/renderer/reader/chapter-html.ts`) {
        const before = "csp.setAttribute('content', FRAME_CSP)";
        if (!code.includes(before)) this.error("EPUB chapter policy changed: review the scoped HTTP asset adapter");
        return `import { epubBookCsp } from ${JSON.stringify(here("../../packages/contracts/src/epub.ts"))};\n` + code.replace(before, "csp.setAttribute('content', epubBookCsp(input.baseUrl))");
      }
      if (id === `${ieum}/apps/epub/src/renderer/App.tsx`) {
        const marker = "  // ---- saving (the editing screen sends its pending edits before these) ----";
        const readOnly = "editor.setBookReadOnly(opened.readOnly !== null)";
        if (!code.includes(marker) || !code.includes(readOnly)) this.error("EPUB editor changed: review recovery and read-only adapters");
        return code.replace(readOnly, "editor.setBookReadOnly(opened.readOnly !== null || opened.workbenchReadOnly === true)")
          .replace(marker, `  useEffect(() => {
    const flush = () => {
      const done = (ok) => window.dispatchEvent(new CustomEvent('workbench:epub:flushed', { detail: ok }));
      if (editor.composing) { done(false); return; }
      void editor.flush().then(() => done(true), () => done(false));
    };
    window.addEventListener('workbench:epub:flush', flush);
    return () => window.removeEventListener('workbench:epub:flush', flush);
  }, [editor]);\n\n${marker}`);
      }
      if (id === `${ieum}/apps/pdf/src/renderer/ai/transport.ts`) {
        if (!code.includes('  return createIpcTransport<AiSettings>({')) throw new Error('PDF transport boundary changed');
        return code.replace('  return createIpcTransport<AiSettings>({', '  const api = hooks?.workbenchApi ?? window.pdfApi;\n  return createIpcTransport<AiSettings>({').replaceAll('window.pdfApi.', 'api.');
      }
      if (id === `${ieum}/apps/pdf/src/renderer/doc-jobs/model-call.ts`) {
        const marker = '      const transport = createElectronTransport(o.settings, {';
        if (!code.includes(marker)) throw new Error('PDF model-call boundary changed');
        return code.replace(marker, marker + '\n        workbenchApi: window.workbenchPdfJobs.model(o.workbenchLongJob === true),');
      }
      const pdfLongCall = new Map([
        ['ai-read/AiPageReading.tsx', 'const ask = createModelCall({'],
        ['translate/DocumentTranslation.tsx', 'const ask = createModelCall({'],
        ['highlight/AiHighlights.tsx', 'const ask = createModelCall({'],
        ['bilingual/actions-controller.ts', 'const ask = createModelCall({'],
        ['ai/insights/InsightsCard.tsx', 'const call = createModelCall({\n      settings: () => confirmed.settings,'],
      ]).get(id.replace(`${ieum}/apps/pdf/src/renderer/`, ''));
      if (pdfLongCall) {
        if (!code.includes(pdfLongCall)) throw new Error('PDF long-job caller changed');
        return code.replace(pdfLongCall, pdfLongCall + '\n        workbenchLongJob: true,');
      }
      if (id === `${ieum}/apps/epub/src/renderer/translate/BookTranslation.tsx`) {
        const marker = "const ask = createModelCall({\n          api,";
        if (code.split(marker).length !== 2) this.error("EPUB book-job stream boundary changed");
        return code.replace(marker, "const ask = createModelCall({\n          api: window.workbenchOfficeAi.job,");
      }
      if (id === `${ieum}/node_modules/mind-elixir/dist/MindElixir.js`) {
        // Chromium focuses a contenteditable when a Range is selected. WebKit does not.
        // Focus explicitly for topic, summary and relationship-label keyboard editing.
        const before = "function Ze(e) {\n  const t = document.createRange();";
        if (!code.includes(before) || (code.match(/Ze\(/g) ?? []).length !== 3) this.error("mind-elixir changed: review the input focus adapter");
        return code.replace(before, "function Ze(e) {\n  e.focus();\n  const t = document.createRange();");
      }
      if (id === `${ieum}/apps/mindmap/src/renderer/App.tsx`) {
        const before = "flush: (commit) =>\n      controllers.current.forEach((each) => {";
        const after = "each.flush()\n      }),\n    saving:";
        const clean = "if (!sessionRef.current?.dirty) {\n          api.sendCloseSaveResult(true)";
        const saved = "api.sendCloseSaveResult(await doSave('save'))";
        if (![before, after, clean, saved].every(marker => code.includes(marker))) this.error("Mindmap recovery changed: review the pending note and save acknowledgement adapters");
        // React's dirty effect can lag a successful save. Publish the current session state
        // before its acknowledgement; edits made during the save must still stay dirty.
        return code.replace(before, "flush: (commit) =>\n      (commit && noteRef.current?.commit(), controllers.current.forEach((each) => {")
          .replace(after, "each.flush()\n      })),\n    saving:")
          .replace(clean, "if (!sessionRef.current?.dirty) {\n          api.setDirty(false)\n          api.sendCloseSaveResult(true)")
          .replace(saved, "const saved = await doSave('save')\n        api.setDirty(sessionRef.current?.dirty === true)\n        api.sendCloseSaveResult(saved)");
      }
      if (id === `${ieum}/apps/markdown/src/renderer/editor/localImage.ts`) {
        for (const [name, adapter] of [["resolveImageSrc", "resolveTextImage"], ["unresolveImageSrc", "unresolveTextImage"]]) {
          const pattern = new RegExp(`export function ${name}\\(src: string, baseDir: string \\| null = imageBaseDir\\): string \\{[\\s\\S]*?\\n\\}`);
          if (!pattern.test(code)) this.error("Markdown image resolver changed: review the scoped asset adapter");
          code = code.replace(pattern, `export function ${name}(src: string): string { return ${adapter}(src); }`);
        }
        return `import { resolveTextImage, unresolveTextImage } from ${JSON.stringify(here("./src/text-assets.ts"))};\n${code}`;
      }
      if (id !== `${ieum}/apps/html/src/renderer/App.tsx`) return null;
      const calls = code.match(/window\.htmlApi\.updatePreview\(/g) ?? [];
      if (calls.length !== 2 || !code.includes("(nextText: string, reload = true) => {")) this.error("HTML preview changed: review the HTTP synchronization adapter");
      return code.replaceAll("window.htmlApi.updatePreview(", "await window.htmlApi.updatePreview(")
        .replace("(nextText: string, reload = true) => {", "async (nextText: string, reload = true) => {");
    },
  };
}

/**
 * TipTap's React binding (@tiptap/react 3.31, EditorInstanceManager.scheduleDestroy) destroys an
 * editor that is not mounted 1 ms after it was made. WebKit runs that timer before React's first
 * effects, so the Word editor's first instance is destroyed while it is being mounted and the page
 * crashes on it. Wait 10 s instead: the guard only exists to clean up editors that never mount.
 * Applied at build time; the vendored source is not edited.
 */
function tiptapMountGrace(): Plugin {
  const pattern = /(this\.scheduledDestructionTimeout = setTimeout\(\(\) => \{[\s\S]*?\}, )1(\);)/;
  return {
    name: "workbench-tiptap-mount-grace",
    transform(code, id) {
      if (!/[/\\]@tiptap[/\\]react[/\\]dist[/\\]index\.js$/.test(id)) return null;
      if (!pattern.test(code)) this.error("@tiptap/react changed: check the mount-grace patch in apps/office/vite.config.ts");
      return code.replace(pattern, (_, head: string, tail: string) => `${head}10000${tail}`);
    },
  };
}

export default defineConfig({
  base: "/office/",
  plugins: [
    {
      name: "workbench-office-ui-font", enforce: "pre",
      transform(code, id) {
        if (id !== `${packages}/ui/src/tokens.css`) return null;
        return code.replaceAll("genoffice-app://ui-fonts/", "../ui-fonts/");
      },
      generateBundle() {
        for (const file of ["PretendardVariable.ttf", "LICENSE.txt"]) this.emitFile({ type: "asset", fileName: `fonts/pretendard/${file}`, source: readFileSync(here(`../web/public/fonts/pretendard/${file}`)) });
        this.emitFile({ type: "asset", fileName: "fonts/pretendard/Pretendard-OFL.txt", source: readFileSync(`${packages}/ui/ui-fonts/Pretendard-OFL.txt`) });
      },
    },
    { name: "workbench-sheets-generated-images", enforce: "pre", transform(code, id) {
      if (id !== `${ieum}/apps/sheets/src/preload/index.ts`) return;
      // The original renderer accepts generated file URLs. Its older preload still rejects
      // them before IPC; the shared host only reads its own generated-image cache.
      const before = "!/^https?:\\/\\//i.test(url)";
      if (!code.includes(before)) this.error("Sheets image URL gate changed: review the generated-image adapter");
      return code.replace(before, "!/^(https?|file):\\/\\//i.test(url)");
    } },
    { name: "workbench-docs-copy-lifecycle", enforce: "pre", transform(code, id) {
      if (id !== `${ieum}/apps/docs/src/renderer/file-actions.ts`) return null;
      const marker = "export function save(\n  ctx: FileActionContext,";
      if (!code.includes(marker)) this.error("Docs save boundary changed: review copy lifecycle cleanup");
      return `import { cancelOfficeCopy } from ${JSON.stringify(here("./src/copy.ts"))};\n` + code.replace(marker, "function originalWorkbenchSave(\n  ctx: FileActionContext,")
        + "\nexport async function save(...args: Parameters<typeof originalWorkbenchSave>): Promise<boolean> { try { return await originalWorkbenchSave(...args); } finally { if (args[1]) cancelOfficeCopy(); } }\n";
    } },
    earlierCheckouts(),
    pagePlatform(),
    templateFonts(`${packages}/ui/template-fonts`),
    originalSettingsPanes(),
    originalOfficeConversation(),
    { name: "workbench-pdf-history", enforce: "pre", transform(code, id) {
      return id === `${ieum}/apps/pdf/src/renderer/App.tsx` ? patchPdfTools(patchPdfLoader(patchPdfImageExport(patchPdfCopy(patchPdfHistory(code, here("./src/pdf-history.ts"))), here("./src/pdf-history.ts")), here("./src/pdf-loader.tsx"))) : null;
    } },
    textEditorPlatform(),
    htmlEditor(ieum),
    // The editors' words in plain Korean (design review copy list; the vendored source is not edited).
    koreanCopy(),
    react(),
    tiptapMountGrace(),
    thirdPartyNotices([
      { title: "IeumOffice / GenOffice (Apache License 2.0)", files: [`${ieum}/NOTICE`, `${ieum}/LICENSE`] },
      { title: "Unicode data used by IeumOffice", files: [`${ieum}/LICENSE-UNICODE.txt`] },
      { title: "rhwp editor / WASM engine", files: [here("./public/studio/LICENSE-rhwp.txt"), here("./public/studio/THIRD-PARTY-LICENSES-rhwp.md")] },
      { title: "libhangul Hanja dictionary (한자 변환, BSD-3-Clause)", files: [here("./public/studio/hanja/LICENSE-libhangul-hanja.txt")] },
      { title: "Achmage HOP font, canvas and layout improvements (MIT)", files: [here("../../third_party/hop/LICENSE")] },
      {
        title: "Fonts bundled with the editors",
        files: [`${ieum}/apps/docs/src/renderer/fonts/README.md`, `${packages}/ui/src/fonts/README.md`, `${ieum}/apps/docs/src/renderer/fonts/LICENSE-OFL.txt`],
      },
    ], [
      {
        title: "Rust crates in the spreadsheet engine (assets/xlsx-engine-*.wasm)",
        manifest: here("./native/xlsx-wasm/Cargo.toml"),
        target: "wasm32-wasip1",
        about: [
          "The spreadsheet engine is IeumOffice's xlsx engine (apps/sheets/native/xlsx-engine, Apache-2.0,",
          "above) built for WebAssembly by Workbench (apps/office/native/xlsx-wasm, with wasi.patch).",
        ],
        alsoContains: [
          "Rust standard library — MIT OR Apache-2.0 — https://github.com/rust-lang/rust",
          "wasi-libc — Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT — https://github.com/WebAssembly/wasi-libc",
          "  Its parts from musl (https://musl.libc.org):",
          "",
          "  Copyright © 2005-2020 Rich Felker, et al.",
          "",
          "  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and",
          "  associated documentation files (the \"Software\"), to deal in the Software without restriction,",
          "  including without limitation the rights to use, copy, modify, merge, publish, distribute,",
          "  sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is",
          "  furnished to do so, subject to the following conditions:",
          "",
          "  The above copyright notice and this permission notice shall be included in all copies or",
          "  substantial portions of the Software.",
          "",
          "  THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT",
          "  NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND",
          "  NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES",
          "  OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN",
          "  CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.",
        ],
      },
    ]),
  ],
  resolve: { alias: aliases },
  // The slides main code reads its own location at load time (session-state.ts).
  define: { __dirname: JSON.stringify("/app/main") },
  worker: {
    format: "es",
    plugins: () => [workbenchPlatform(), collectModules()],
  },
  server: { port: 5175, fs: { allow: [fileURLToPath(new URL("../..", import.meta.url))] } },
  build: {
    outDir: fileURLToPath(new URL("../web/dist/office", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 6000,
    rollupOptions: { input: { executor: here("./executor.html"), knowledge: here("./knowledge.html"), settings: here("./settings.html"), docs: here("./docs.html"), slides: here("./slides.html"), sheets: here("./sheets.html"), hwp: here("./hwp.html"), markdown: here("./markdown.html"), html: here("./html.html"), pdf: here("./pdf.html"), mindmap: here("./mindmap.html"), epub: here("./epub.html") } },
  },
});
