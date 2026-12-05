import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import JSZip from "jszip";
import { expect, it, vi } from "vitest";
import { vfs } from "../platform/fs.ts";

const wasm = join(import.meta.dirname, "xlsx-engine.wasm");

// Run the editor's WASI client, using the generated artifact that Vite loads in the worker.
it.skipIf(!existsSync(wasm))("filters and reads sparse Excel rows, then exports their values to ODS", async () => {
  const { XlsxSidecarClient } = await import("./engine-client.ts");
  vi.stubGlobal("fetch", async () => new Response(Uint8Array.from(readFileSync(wasm))));
  const client = new XlsxSidecarClient();
  try {
    const zip = await JSZip.loadAsync(readFileSync(join(import.meta.dirname, "../../../../scripts/fixtures/supplies.xlsx")));
    zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B5002"/><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>구분</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>제외</t></is></c></row>
      <row r="5002"><c r="A5002" t="inlineStr"><is><t>A &amp; B</t></is></c><c r="B5002"><v>22</v></c></row>
      </sheetData></worksheet>`);
    vfs.mkdir("/tmp");
    vfs.write("/work/source.xlsx", await zip.generateAsync({ type: "uint8array" }));
    const opened = await client.open("/work/source.xlsx") as { sessionId: string; sheets: { id: string }[] };
    const sheet = { sessionId: opened.sessionId, sheetId: opened.sheets[0]!.id };
    const filtered = await client.filterRows({
      ...sheet, startRow: 1, endRow: 5001, spans: [{ startRow: 1, endRow: 5001, fileStartRow: 1 }],
      criteria: [{ fileColumn: 0, predicate: { kind: "values", values: ["A & B"], blank: false } }],
    }) as { ready: boolean; hidden: string };
    expect(filtered.ready).toBe(true);
    const hidden = Buffer.from(filtered.hidden, "base64");
    expect(hidden[0]! & 1).toBe(1);
    expect(hidden[625]! & 1).toBe(0);
    const range = await client.readRange({ ...sheet, mode: "viewport", rows: [5001], range: { startRow: 1, endRow: 5001, startColumn: 0, endColumn: 1 } });
    expect(range).toMatchObject({ cells: [{ row: 5001, value: "A & B" }, { row: 5001, value: 22 }] });
    await client.close(sheet.sessionId);
    await client.convertToOds({ path: "/work/source.xlsx", targetPath: "/work/export.ods" });
    const ods = await JSZip.loadAsync(vfs.read("/work/export.ods")!);
    expect(await ods.file("content.xml")!.async("string")).toContain("A &amp; B");
  } finally {
    vi.unstubAllGlobals();
    vfs.remove("/work/source.xlsx");
    vfs.remove("/work/export.ods");
  }
});
