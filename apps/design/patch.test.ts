import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { patchDesign } from "./patch";

const vendor = fileURLToPath(new URL("../../vendor/doory/src/", import.meta.url));

// Every place the vendored editor hands a file to the browser (or calls a helper that does), and what the patched
// source must say instead. doory 0.3.1: the five export call sites plus the project-backup helper and its caller.
const sites: Record<string, RegExp> = {
  "editor/engine/export/exporter.ts": /await globalThis\.workbenchDesignDownloads\(files\)/,
  "editor/TopBar.tsx": /await downloadFiles\(files\)/,
  "editor/dialogs/DownloadDialog.tsx": /await downloadFiles\(out\)/,
  "editor/presenter/commands.tsx": /await downloadFiles\(\[file\]\)/,
  "editor/dialogs/video/VideoSection.tsx": /await downloadFiles\(\[\{ blob/,
  "lib/download.ts": /await globalThis\.workbenchDesignDownloads\(\[\{ blob, filename \}\]\)/,
  "editor/builtins/commands.tsx": /await downloadBlob\(project\.blob, project\.filename\)/,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "dev" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

it("routes every pinned download call site through Workbench and fails closed when a source seam changes", () => {
  for (const [file, expected] of Object.entries(sites)) {
    const path = join(vendor, file);
    const source = readFileSync(path, "utf8");
    const patched = patchDesign(path, source);
    expect(patched, file).not.toBe(source);
    expect(patched, file).toMatch(expected);
    expect(patched, file).not.toMatch(/\.download = /);
    const renamed = source.replaceAll("downloadFiles", "changedDownload").replaceAll("downloadBlob", "changedDownload");
    expect(() => patchDesign(path, renamed), file).toThrow();
  }
});

it("knows every vendored file that starts a browser download or calls a download helper", () => {
  const found = sources(vendor)
    .filter((path) => {
      const text = readFileSync(path, "utf8");
      return /\.download = /.test(text) || /(?<![.\w])(downloadFiles|downloadBlob)\(/.test(text);
    })
    .map((path) => path.slice(vendor.length))
    .sort();
  expect(found).toEqual(Object.keys(sites).sort());
});
