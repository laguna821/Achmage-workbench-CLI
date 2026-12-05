import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, cpSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pdfHostPlugin } from './pdf-platform.mjs';
import { officeProviderHostPlugin } from './office-provider-platform.mjs';
import { officeFileParsePlugin } from './office-file-parse-platform.mjs';
import { hwpEnginePlugin } from './hwp-engine-platform.mjs';
import { officeShellHostPlugin } from './office-shell-platform.mjs';
import { ieumEarlierResolve } from './ieum-earlier-source.mjs';
import { RESOLVE_GUARD_BANNER, REQUIRE_BANNER, TICKET_HOLDERS } from './host-resolve-guard.mjs';
import { extensionRuntimeExternals, copyExtensionRuntimeAssets } from '../extension-runtime/package-assets.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
await import('./emit-paseo-host.mjs');
const pin = readFileSync(new URL('../vendor/ieumoffice.PINNED', import.meta.url), 'utf8').match(/^commit: (.+)$/m)?.[1];
if (execFileSync('git', ['-C', `${root}vendor/ieumoffice`, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== pin) throw new Error('Ieum source differs from the reviewed pin');
const entryPoints = { 'voice-worker': 'vendor/paseo/voice-server/src/server/speech/providers/local/worker-process.ts', 'workbench-service': 'apps/host/src/daemon/cli.ts', host: 'apps/host/src/main.ts', 'hwp-cli': 'apps/host/src/hwp-cli.ts', 'hangul-picture-job': 'apps/host/src/hangul-picture-job.ts', 'office-convert-job': 'apps/host/src/office-convert-job.ts', 'ieum-setup': 'apps/host/src/ieum-setup.ts', 'cleanup-legacy': 'apps/host/src/cleanup-legacy.ts', 'pdf-structure-job': 'apps/host/src/pdf-structure-job.mjs', 'workbench-client': 'packages/client/src/cli.ts', 'workbench-mcp': 'packages/client/src/mcp.ts', 'update-helper': 'apps/host/src/update-helper.ts' };
// The installed version the in-app update compares against (app-update). WORKBENCH_BUILD_VERSION only for
// the update proof's deliberately older test build; WORKBENCH_UPDATE_TEST_KEYS adds a throwaway public key
// to a TEST build — the release web job sets neither, so a release gateway trusts only the listed keys.
const buildVersion = process.env.WORKBENCH_BUILD_VERSION || JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const pick = (holders) => Object.fromEntries(Object.entries(entryPoints).filter(([name]) => TICKET_HOLDERS.includes(name) === holders));
// The resolve guard only in the bundles that hold the vault's ticket (host-resolve-guard.mjs); the job
// bundles without it (the voice worker loads its runtime from <data>/voice: check F2).
for (const [entries, banner] of [[pick(true), RESOLVE_GUARD_BANNER], [pick(false), REQUIRE_BANNER]]) await build({
  absWorkingDir: root,
  entryPoints: entries,
  outdir: process.env.WORKBENCH_HOST_BUILD_DIR ?? 'apps/host/dist', outExtension: { '.js': '.mjs' },
  external: extensionRuntimeExternals,
  bundle: true, platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning',
  define: {
    __WORKBENCH_GOOGLE_CLIENT_ID__: JSON.stringify(process.env.WORKBENCH_GOOGLE_CLIENT_ID ?? ''),
    __WORKBENCH_GOOGLE_CLIENT_SECRET__: JSON.stringify(process.env.WORKBENCH_GOOGLE_CLIENT_SECRET ?? ''),
    __WORKBENCH_VERSION__: JSON.stringify(buildVersion),
    __WORKBENCH_UPDATE_TEST_KEYS__: JSON.stringify(process.env.WORKBENCH_UPDATE_TEST_KEYS ?? ''),
  },
  plugins: [pdfHostPlugin(), officeProviderHostPlugin(), officeFileParsePlugin(), hwpEnginePlugin(), officeShellHostPlugin(),
    { name: 'workbench-ieum-earlier-source', setup(b) { b.onResolve({ filter: /^@ieum-(hwp|drive)\// }, ({ path }) => ({ path: ieumEarlierResolve(path) })); } }],
  banner: { js: banner },
});

await copyExtensionRuntimeAssets(process.env.WORKBENCH_HOST_BUILD_DIR ?? "apps/host/dist");

// The first-page picture's rasterizer (resvg, MPL-2.0): its WebAssembly beside the job, and its notice.
const hostOut = resolve(root, process.env.WORKBENCH_HOST_BUILD_DIR ?? "apps/host/dist");
cpSync(`${root}node_modules/@resvg/resvg-wasm/index_bg.wasm`, resolve(hostOut, "resvg_bg.wasm"));
cpSync(`${root}third_party/resvg-wasm`, resolve(hostOut, "licenses/resvg-wasm"), { recursive: true });
const hwp5 = resolve(root, "vendor/ieumoffice/packages/hwp5-wasm/pkg");
const hwp5Binary = resolve(hwp5, "hwp5_wasm_bg.wasm");
const hwp5Info = JSON.parse(readFileSync(resolve(hwp5, "manifest.json"), "utf8"));
if (createHash("sha256").update(readFileSync(hwp5Binary)).digest("hex") !== hwp5Info.wasmSha256) throw new Error("HWP5 stream codec differs from Ieum's release manifest");
cpSync(hwp5Binary, resolve(hostOut, "hwp5_wasm_bg.wasm"));
// The xlsx engine's WebAssembly (the Excel editor's build, made by the office build before this one) beside
// the conversion job (office-convert.ts: .ods → .xlsx copies, old .xls for the office command line).
const xlsxWasm = `${root}apps/office/src/sheets/xlsx-engine.wasm`;
if (existsSync(xlsxWasm)) {
  const manifestPath = xlsxWasm.replace(/\.wasm$/, ".build.json");
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;
  if (manifest?.ieumCommit !== pin || manifest.wasmSha256 !== createHash("sha256").update(readFileSync(xlsxWasm)).digest("hex")) {
    throw new Error("The XLSX engine differs from its release inputs. Run bash apps/office/native/build-xlsx-wasm.sh.");
  }
  cpSync(xlsxWasm, resolve(hostOut, "xlsx-engine.wasm"));
  cpSync(manifestPath, resolve(hostOut, "xlsx-engine.build.json"));
}
else console.warn("build-host: apps/office/src/sheets/xlsx-engine.wasm is missing (build the office editors first): .ods and .xls conversions will be refused");

// Official import-only installer; preserves its Apache notice and package-relative helpers.
const desktopInstallerTarget = resolve(root, process.env.WORKBENCH_HOST_BUILD_DIR ?? "apps/host/dist", "node_modules/@workbench/agent-desktop-installer");
mkdirSync(desktopInstallerTarget, { recursive: true });
cpSync(`${root}vendor/agent-desktop/npm`, desktopInstallerTarget, { recursive: true });
