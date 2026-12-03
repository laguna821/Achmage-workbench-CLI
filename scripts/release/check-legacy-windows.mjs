// Exercise the immutable 0.5.7 parser, redirect policy and production keys with Node 24+.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const legacy = "ff4feba831593fe6528044e0e099466bf1f92141";
const dir = mkdtempSync(join(tmpdir(), "wb-legacy-"));
try {
  for (const name of ["download", "manifest"]) {
    writeFileSync(join(dir, name + ".ts"), execFileSync("git", ["show", legacy + ":apps/host/src/app-update/" + name + ".ts"]));
  }
  const m = await import(pathToFileURL(join(dir, "manifest.ts")));
  const d = await import(pathToFileURL(join(dir, "download.ts")));
  const source = d.updateSource({});
  const folder = process.argv[2];
  const read = (name, max) => folder ? readFileSync(join(folder, name)) : d.fetchSmall(source, name, max);
  const [bytes, sig] = await Promise.all([read("update.json", m.MANIFEST_MAX_BYTES), read("update.json.sig", m.SIGNATURE_MAX_BYTES)]);
  if (!m.verifyManifestSignature(bytes, sig, m.UPDATE_PUBLIC_KEYS)) throw Error("0.5.7 refused the signature");
  const manifest = m.parseManifest(bytes);
  if (!m.isNewer(manifest.version, "0.5.7")) throw Error("Expected an upgrade from 0.5.7");
  const asset = manifest.assets.nsis;
  if (!asset) throw Error("Missing Windows installer");
  if (!folder) {
    // Probe the actual CDN with the same manual redirects as the released downloader, without saving the installer.
    const observed = [];
    const probe = async (url, options) => {
      const r = await fetch(url, options);
      observed.push([url.hostname, r.status]);
      if (r.status !== 200) return r;
      await r.body.cancel();
      if (Number(r.headers.get("content-length")) !== asset.size) throw Error("Published installer size mismatch");
      return new Response("ok");
    };
    await d.fetchSmall(source, asset.name, 2, probe);
    console.log(JSON.stringify(observed));
  }
  console.log(JSON.stringify({ legacy, version: manifest.version, windows: asset }));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
