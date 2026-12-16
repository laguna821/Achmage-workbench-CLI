import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_BEHIND } from './hwp-engine-behind.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const folder = resolve(root, 'third_party/hop');
const manifest = JSON.parse(readFileSync(resolve(folder, 'manifest.json'), 'utf8'));
for (const file of manifest.files) {
  const path = resolve(folder, file.output);
  const rel = relative(root, path);
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel.startsWith('..\\')) throw new Error('HOP source path outside the repository');
  const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (actual !== file.outputSha256) throw new Error(`HOP source differs from reviewed adaptation: ${file.output}`);
}
console.log(`HOP: ${manifest.files.length} pinned source adaptations checked`);

// HOP's look of the studio (hop-look): every role HOP's theme binds on the studio's tokens is bound by the role map
// in hangul-studio.css (on the app's colour set), and HOP's icon sheets are the ones the studio ships.
{
  const hop = readFileSync(resolve(folder, 'achmage-theme.css'), 'utf8');
  const hopBlock = /:root:root:root\s*\{([^}]*)\}/.exec(hop)?.[1] ?? '';
  const roles = [...hopBlock.matchAll(/(--(?!ach-)[\w-]+)\s*:/g)].map((match) => match[1]);
  if (roles.length < 30) throw new Error('HOP theme: role list not found in the pinned achmage-theme.css');
  const studio = readFileSync(resolve(root, 'apps/office/src/ui-adapters/hangul-studio.css'), 'utf8');
  const mapBlock = /__WB_ROOT__:root:root\s*\{([^}]*)\}/.exec(studio)?.[1] ?? '';
  const missing = roles.filter((role) => !new RegExp(`(^|[\\s;])${role}\\s*:`).test(mapBlock));
  if (missing.length) throw new Error(`HOP theme roles not bound by hangul-studio.css: ${missing.join(', ')}`);
  let sheets = 0;
  for (const asset of manifest.studioAssets ?? []) {
    const shipped = resolve(root, asset.shippedAs);
    if (!existsSync(shipped)) continue; // the studio is built output (apps/office/public/studio is not in git)
    if (createHash('sha256').update(readFileSync(shipped)).digest('hex') !== asset.sourceSha256) throw new Error(`studio icon sheet differs from HOP's: ${asset.shippedAs}`);
    sheets++;
  }
  console.log(`HOP: ${roles.length} theme roles bound by the studio's role map; ${sheets}/${(manifest.studioAssets ?? []).length} shipped icon sheets equal HOP's${sheets ? '' : ' (studio not built here)'}`);
}

// Verify the active studio's engine against the full patch list at the pinned IeumOffice release.
const set = JSON.parse(readFileSync(resolve(folder, 'patches-0.9.1/manifest.json'), 'utf8'));
const ieumDir = resolve(root, 'vendor/ieumoffice/vendor/rhwp-core');
const upstream = JSON.parse(readFileSync(resolve(ieumDir, 'package.json'), 'utf8'));
const ieumPin = readFileSync(resolve(root, 'vendor/ieumoffice.PINNED'), 'utf8').match(/^commit: (.+)$/m)?.[1];
const behind = set.ieum.commit === ieumPin ? [] : ENGINE_BEHIND.commit === ieumPin && ENGINE_BEHIND.from === set.ieum.commit ? ENGINE_BEHIND.patches : null;
const expectedEngine = behind?.length ? ENGINE_BEHIND.engine : set.ieum.engine;
if (behind === null || expectedEngine !== upstream.version || upstream.rhwp.commit !== set.base.commit) throw new Error('The Hangul patch set differs from the pinned IeumOffice engine');
const upstreamCopies = set.patches.filter((entry) => entry.source === 'ieum');
if (JSON.stringify(upstream.rhwp.patches) !== JSON.stringify([...upstreamCopies.map((entry) => entry.file.slice(5)), ...behind])) throw new Error('The combined engine is missing or has reordered IeumOffice patches');
if (behind.length) console.log(`HOP: the engine lacks ${behind.length} newer IeumOffice engine patches (${behind[0].slice(0, 4)}–${behind.at(-1).slice(0, 4)}); its patch set is IeumOffice ${set.ieum.tag}'s`);
for (const entry of upstreamCopies) {
  const upstreamPatch = readFileSync(resolve(ieumDir, 'patches', entry.file.slice(5)));
  if (createHash('sha256').update(upstreamPatch).digest('hex') !== entry.upstreamSha256) throw new Error(`IeumOffice patch contents changed: ${entry.file}`);
}
for (const patch of set.patches) {
  if (patch.file.includes('/') || patch.file.includes('\\')) throw new Error(`0.9.1 patch outside its folder: ${patch.file}`);
  const actual = createHash('sha256').update(readFileSync(resolve(folder, 'patches-0.9.1', patch.file))).digest('hex');
  if (actual !== patch.sha256) throw new Error(`0.9.1 patch differs from its manifest: ${patch.file}`);
  // schema 2 (0.9.1-workbench.1): source ieum = IeumOffice's engine patch byte for byte; hop = HOP's
  // patch in its 0.9.1 form (its 0.8.7 original still in this repository); workbench = Workbench's own
  if (typeof patch.reason !== 'string' || !patch.reason || typeof patch.upstreamId !== 'string') throw new Error(`0.9.1 patch without reason/upstream id: ${patch.file}`);
  const ieum = patch.source === 'ieum' && patch.status === 'verbatim' && patch.file === `ieum-${patch.upstreamId.split('/').pop()}` && patch.sha256 === patch.upstreamSha256;
  const hop = patch.source === 'hop' && ['ported', 'unchanged', 'upstream-test', 're-based'].includes(patch.status) && /^HOP \d{4}$/.test(patch.upstreamId);
  const own = patch.source === 'workbench' && ['new', 'ported'].includes(patch.status) && /^Workbench \d{4}\b/.test(patch.upstreamId);
  if (!ieum && !hop && !own) throw new Error(`0.9.1 patch without source/status: ${patch.file}`);
  // the 0.8.7 original a HOP patch was made from is still the one in this repository
  if (patch.upstreamPath !== undefined) {
    const source = resolve(root, patch.upstreamPath);
    const rel = relative(root, source);
    if (!rel || isAbsolute(rel) || rel.startsWith('..')) throw new Error(`0.9.1 patch source outside the repository: ${patch.file}`);
    if (createHash('sha256').update(readFileSync(source)).digest('hex') !== patch.upstreamSha256) throw new Error(`0.9.1 patch source changed: ${patch.file} (${patch.upstreamPath})`);
  }
}
const engine = JSON.parse(readFileSync(resolve(folder, 'rhwp-core-0.9.1/package.json'), 'utf8')).rhwp;
if (engine.tag !== set.base.tag || engine.commit !== set.base.commit) throw new Error('0.9.1 engine and patch set name different commits');
if (JSON.stringify(engine.patches) !== JSON.stringify(set.patches.map((patch) => patch.file))) throw new Error('0.9.1 engine was not built from this patch set');
if (set.schema !== 2 || JSON.parse(readFileSync(resolve(folder, 'rhwp-core-0.9.1/package.json'), 'utf8')).version !== set.version) throw new Error('0.9.1 engine version differs from its patch set');
const wasm = createHash('sha256').update(readFileSync(resolve(folder, 'rhwp-core-0.9.1/rhwp_bg.wasm'))).digest('hex');
if (wasm !== engine.wasmSha256) throw new Error('0.9.1 engine WASM differs from its recorded hash');
console.log(`HOP: rhwp ${set.base.tag} patch set ${set.version} (${set.patches.length} patches: ${['ieum', 'hop', 'workbench'].map((kind) => `${set.patches.filter((patch) => patch.source === kind).length} ${kind}`).join(', ')}) and its engine checked`);
