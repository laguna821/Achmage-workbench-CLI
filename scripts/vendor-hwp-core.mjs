// The save flow and read/write corrections used by Ieum's HWP renderer. Keep exact source hashes.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IEUM_HWP_DIR, IEUM_HWP_PIN_FILE } from './ieum-earlier-source.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = join(root, IEUM_HWP_DIR), destination = join(root, 'third_party/ieumoffice');
const mode = process.argv[2] ?? '--check';
if (!['--write', '--check'].includes(mode)) throw new Error('Use --write or --check');
const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (commit !== readFileSync(join(root, IEUM_HWP_PIN_FILE), 'utf8').match(/^commit: (.+)$/m)?.[1]) throw new Error('Ieum source differs from its pin');
// preview-parts (v0.13.0, decision 0146): save-fixes writes the saved file's preview (PrvText/PrvImage) through it
const names = ['hwp5-file', 'tracked-changes', 'field-kinds', 'section-tails', 'tab-widths', 'save-plan', 'save-fixes', 'memos', 'preview-parts'];
const files = [...names.map((name) => [`apps/hwp/src/main/${name}.ts`, `hwp/${name}.ts`]), ['packages/file-parse/src/hwp.ts', 'file-parse/hwp.ts'], ['apps/hwp/src/renderer/save-flow.ts', 'hwp/save-flow.ts'],
  // v0.13.7+: the HWP reader masks hidden-information marks (hwp-redaction) with agent-core's leaf helpers
  ['packages/file-parse/src/hwp-redaction.ts', 'file-parse/hwp-redaction.ts'], ['packages/file-parse/src/redaction-error.ts', 'file-parse/redaction-error.ts'],
  ...['hiding-memo', 'hiding-langs', 'redact-core'].map((name) => [`packages/agent-core/src/${name}.ts`, `agent-core/${name}.ts`])];
const sha = (data) => createHash('sha256').update(data).digest('hex');
const manifest = { source: 'https://github.com/pblsketch/ieumoffice', commit, changes: 'Attribution headers; explicit .ts imports; local HWP contract/ZIP gate/file parser; pinned shared layout engine and HWP5 stream codec resource resolvers', files: [] };
for (const [input, output] of files) {
  const original = readFileSync(join(source, input), 'utf8');
  let text = original.replace(/\bfrom (['"])(\.[^'"]+)\1/g, (_, q, path) => `from ${q}${/\.(ts|mjs|js)$/.test(path) ? path : path + '.ts'}${q}`)
    .replaceAll("'../../studio-plugin/save-readback.mjs'", "'../../../vendor/ieumoffice/apps/hwp/studio-plugin/save-readback.mjs'")
    .replace(/'@genoffice\/agent-core\/(hiding-memo|redact-core)'/g, "'../agent-core/$1.ts'")
    .replaceAll("'../shared/ipc.ts'", "'../../../packages/contracts/src/hwp.ts'")
    .replaceAll("'@genoffice/file-parse'", "'../file-parse/hwp.ts'")
    .replaceAll("'@genoffice/docx-engine'", "'../zip-gate/index.ts'")
    .replaceAll("'@rhwp/core'", "'../../../third_party/hop/engine.ts'");
  // The stream codec is shipped next to the gateway. Test/checkouts read the identical pinned upstream binary.
  if (output === 'hwp/hwp5-file.ts' || output === 'hwp/tracked-changes.ts') {
    text = text.replaceAll("'@genoffice/hwp5-wasm'", "'../../../vendor/ieumoffice/packages/hwp5-wasm/src/index.ts'");
    // v0.13.7 moved the OLE2 padding fix into a shared module (no imports of its own): read from the pinned checkout
    text = text.replaceAll("'@genoffice/electron-utils/ole2-padding'", "'../../../vendor/ieumoffice/packages/electron-utils/src/ole2-padding.ts'");
  }
  if (output === 'hwp/hwp5-file.ts') {
    const fallback = "return createRequire(import.meta.url).resolve('@genoffice/hwp5-wasm/pkg/hwp5_wasm_bg.wasm')";
    if (text.split(fallback).length !== 2) throw new Error('HWP5 stream codec resource hook changed upstream');
    text = text.replace("import { createRequire } from 'node:module'", "import { hwp5WasmPath } from '../../../apps/host/src/hwp-resource.ts'")
      .replace(fallback, "return hwp5WasmPath()");
  }
  if (output === 'hwp/save-flow.ts') text = text.replace('  HwpApi,', '  HwpSaveApi,\n  HwpSubmissionApi,').replaceAll('Pick<HwpApi,', 'Pick<HwpSaveApi,').replace(/Pick<\n    HwpApi,\n    'beginSubmissionSave'/, "Pick<\n    HwpSubmissionApi,\n    'beginSubmissionSave'");
  if (output === 'file-parse/hwp.ts') {
    text = text.replace("import { createRequire } from 'node:module'\n", '').replace("import { join } from 'node:path'\n", '');
    // v0.13.0 exports it: the module keeps the name, answered by Workbench's resolver
    const start = text.indexOf('export function rhwpWasmPath(): string {'), end = text.indexOf('\nlet engine:', start);
    if (start < 0 || end < 0 || text.indexOf('export function rhwpWasmPath(): string {', start + 1) >= 0) throw new Error('HWP parser resource hook changed upstream');
    text = text.slice(0, start) + "import { hwpWasmPath as rhwpWasmPath } from '../../../apps/host/src/hwp-resource.ts'\nexport { rhwpWasmPath }\n" + text.slice(end);
  }
  text = `// Adapted from IeumOffice ${input} @ ${commit}.\n// Apache-2.0; see ../LICENSE and ../NOTICE. Changes recorded in hwp.manifest.json.\n` + text;
  const path = join(destination, output);
  if (mode === '--write') { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); }
  else if (readFileSync(path, 'utf8') !== text) throw new Error(`Vendored HWP source differs: ${output}`);
  manifest.files.push({ source: input, output, sourceSha256: sha(original), outputSha256: sha(text) });
}
const path = join(destination, 'hwp.manifest.json'), json = JSON.stringify(manifest, null, 2) + '\n';
if (mode === '--write') writeFileSync(path, json); else if (readFileSync(path, 'utf8') !== json) throw new Error('HWP manifest differs');
console.log(`${mode.slice(2)}: ${files.length} HWP preservation/read files @ ${commit.slice(0, 12)}`);
