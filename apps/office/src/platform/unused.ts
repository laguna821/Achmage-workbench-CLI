// Electron-only services excluded from the worker. Common AI, skills and persistent style
// data are connected by the document-scoped renderer/host bridge; the original editable page
// builder and template covers run in the worker. Remaining output/windows/media adapters
// are tracked separately in the feature matrix; these stubs do not imply feature parity.

const noop = () => {};
const nothing = async () => null;
const notHere = async () => {
  throw new Error("Workbench에서는 쓰지 않는 기능입니다.");
};

// AI (./ai-ipc, ./ai-run, ./attachments-ipc, ./generate-handoff-ipc, @genoffice/ai-provider[/…],
// @genoffice/ai-search, @genoffice/file-parse, @genoffice/ui/ai-subscription-login-window)
export const registerAiIpc = noop;
export const registerSlidesOnlyAiIpc = noop;
export const registerAttachmentIpc = noop;
export const registerGenerateHandoffIpc = noop;
export const shutdownSubscriptionChildren = noop;
export const closeAllAntigravityPanelSessions = async () => undefined;
export const ensureSubscriptionIpc = noop;
export const sharedSubscriptionStatuses = async () => ({});
export const shutdownCodexAppServers = async () => undefined;
export const chatForProvider = notHere;
export const streamForProvider = notHere;
export const isAiOverloadedError = () => false;
export const maxOutputTokensOf = () => 0;
export const sealAiSecrets = <T>(settings: T) => settings;
export const setAiUserAgent = noop;
export const setRescueFetch = noop;
export const isLocalMediaPathAllowed = () => false;
export const abortMediaCalls = noop;
export const aiToolCapabilities = async () => ({});
export const generateImageTool = notHere;
export const imageSearchTool = notHere;
export const readUrlTool = notHere;
export const webSearchTool = notHere;
export const localMediaRoots = () => [];
export const readAiSettingsFile = () => null;
export const withMediaCallSignal = <T>(_signal: unknown, run: () => T) => run();
export const aiRunBlockChunk = () => null;
export const aiSettingsFromStored = () => null;
export const aiStreamErrorChunk = () => null;
export const resolveAiRunTarget = () => null;
export const subscriptionStreamCallbacks = () => ({});
export const withMeteredAccepted = <T>(value: T) => value;
export const aiSubscriptionLoginWindowText = () => "";
export const ATTACHABLE_EXTS = new Set<string>();
export const ATTACHABLE_IMAGE_EXTS = new Set<string>();
export const ATTACHABLE_MAX_BYTES = 0;
export const ATTACHABLE_IMAGE_MAX_BYTES = 0;
export const parseFileToText = notHere;
// v0.13.0 additions on the same paths: unknown stored settings kept on write, per-type attachment caps,
// draw.io picture names, the ChatGPT sign-in pages (none of it runs here).
export const withStoredUnknownFields = <T>(settings: T) => settings;
export const attachableMaxBytes = () => 0;
export const diagramPictureExtOf = () => null;
export const diagramPictureExtOfName = () => null;
export const aiChatGptSignInPages = () => ({});
// v0.14: the AI proxy route and per-call tool cancellation (slides ai-ipc; no AI runs in the worker).
export const setAiProxyRouteResolver = noop;
export const abortToolCall = noop;
export const withToolCallSignal = <T>(_sender: unknown, _id: unknown, run: (signal: AbortSignal) => T) => run(new AbortController().signal);

// Worker-local hooks replaced by scoped persistence, browser font assets or pending seed integration.
export const cleanupExpiredGeneratedPages = nothing;
export const registerSlidesTemplateBytesIpc = noop;
export const initTemplateFonts = noop;
export const registerTemplateFontsIpc = noop;
export const followTemplateSelection = noop;
export const inheritTemplateSelection = noop;
export const openSlidesSeed = nothing;
export const queueSlidesSeedFor = noop;

// Other windows (./presenter-show, ./pdf-export, ./print-window), the standalone app's test server
// (node:http), its template-font protocol, legacy .xls conversion
export const registerPresenterIpc = noop;
export const exportSlidesPdf = notHere;
export const printSlidesHtml = notHere;
// v0.13.0: the print job of 고급 인쇄 (see ensurePrintLayoutIpc below; never registered here).
export const slidesPrintHtml = () => "";
export const slidesPrintJobPdf = notHere;
export const exportPdf = notHere;
export const printWorkbook = notHere;
export const installStandaloneTemplateFontProtocol = noop;
export const convertLegacyWorkbook = async () => {
  throw new Error("예전 엑셀 형식(.xls)은 Workbench에서 아직 열지 못합니다. .xlsx로 저장한 뒤 열어 주세요.");
};
export const createServer = () => ({ listen: noop, close: noop, on: noop });

// 고급 인쇄 (v0.13.0: @genoffice/electron-utils/print-arranged, sheets ./print-layout): Electron's print and a
// pdfium worker thread. Not connected in Workbench yet: the channels are never registered, so the
// editors' advanced-print requests fail like any unconnected channel. Workbench's own print stays.
export const ensurePrintLayoutIpc = noop;
export const imageSaveDialogSpec = notHere;
export const registerPrintLayoutIpc = noop;
export const registerSheetsPrintLayoutIpc = noop;
export const LABEL_SPEC_FILE_NAME = "print-label-spec.json";

// Projects (@genoffice/project-store)
export class ProjectStore {
  list() {
    return [];
  }
  get() {
    return null;
  }
  ensureDefaultProject() {
    return null;
  }
  rebindChat() {}
  rebindChatToFile() {}
  resolveChatForFile() {
    return null;
  }
}

// The standalone app's proxy setup (undici)
export class ProxyAgent {}
export const setGlobalDispatcher = noop;

// TIFF pictures are shown as missing for now (./tiff-decode)
export const tiffToPng = () => null;

// Complex-script shaping through a hidden renderer (./shaped-metrics)
export const shapedMetricsReady = async () => undefined;
export const refineComplexWidths = async () => false;

// Installing font files (./font-store) and the font picker's extra names (@genoffice/font-metrics)
export const initFontStore = noop;
export const installLocalFontFiles = async () => ({ installed: [], failed: [] });
export const familyInfoFor = async () => [];

export default {};
