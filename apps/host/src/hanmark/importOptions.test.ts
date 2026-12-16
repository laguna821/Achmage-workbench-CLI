import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  ALLOWED_PARSE_OPTION_KEYS, DEFAULT_IMPORT_OPTIONS, FORCED_PARSE_OPTIONS, IMPORT_PRESET_IDS, IMPORT_TABLE_STYLES, initialImportOptions,
  kordocParseOptions, normalizePageRange, normalizeRememberedImportOptions, PINNED_PARSE_DEFAULTS, rememberedImportOptions, toParseOptions,
  type ImportOptions
} from "./importOptions.ts";
import { describeImportFailure, describeImportWarning } from "./messageCatalog.ts";

// Ported from HanMark 3.0.1 tests/importNotation.test.ts ("import notation chosen by the user (R-032)", the parts
// that need no kordoc in-process and no Obsidian settings) and tests/importFlow.test.ts (page ranges, failure texts).
// The Obsidian import job itself is not ported: apps/host/src/hangul-convert.test.ts runs Workbench's.
const FORBIDDEN = ["ocr", "formulaOcr", "filePath", "inlineImages", "imageFormat", "qrCodes", "dropBlankImages", "hancomFallback"];

describe("import notation chosen by the user (R-032)", () => {
  it("defaults to Obsidian tables, script tags on, layout tables unwrapped", () => {
    assert.equal(DEFAULT_IMPORT_OPTIONS.tables, "pipe");
    assert.equal(DEFAULT_IMPORT_OPTIONS.scriptTags, true);
    assert.equal(DEFAULT_IMPORT_OPTIONS.flattenLayout, true);
    assert.equal(DEFAULT_IMPORT_OPTIONS.memos, false);
    assert.equal(DEFAULT_IMPORT_OPTIONS.imagesInFlow, false);
    assert.deepEqual(toParseOptions(DEFAULT_IMPORT_OPTIONS), { layoutTables: "visual", scriptTags: true, tableFormat: "gfm" });
  });

  it("maps the three table styles and never sends htmlTables with tableFormat gfm", () => {
    assert.deepEqual(toParseOptions({ ...DEFAULT_IMPORT_OPTIONS, tables: "mixed" }), { layoutTables: "visual", scriptTags: true, htmlCellLinks: true });
    assert.deepEqual(toParseOptions({ ...DEFAULT_IMPORT_OPTIONS, tables: "html" }), { layoutTables: "visual", scriptTags: true, htmlTables: true, htmlCellLinks: true });
    const onProgress = (): void => {};
    for (const preset of IMPORT_PRESET_IDS) {
      for (const tables of IMPORT_TABLE_STYLES) {
        for (const flag of [false, true]) {
          const sent = kordocParseOptions(toParseOptions({
            ...DEFAULT_IMPORT_OPTIONS, preset, tables, pages: "1-2", scriptTags: flag, flattenLayout: flag, memos: flag, imagesInFlow: flag,
            images: !flag, removeHeaderFooter: flag, dedupeRunningHeaders: flag
          }, { password: "secret", onProgress })) as Record<string, unknown>;
          assert.ok(!(sent.tableFormat === "gfm" && sent.htmlTables), `${preset}/${tables}: gfm with htmlTables`);
          assert.equal(sent.hancomFallback, false);
          assert.equal(sent.ocr, false);
          for (const key of Object.keys(sent)) {
            assert.ok(ALLOWED_PARSE_OPTION_KEYS.has(key) || key in FORCED_PARSE_OPTIONS, `${preset}: ${key} not whitelisted`);
          }
          for (const key of FORBIDDEN.filter((item) => !(item in FORCED_PARSE_OPTIONS))) assert.ok(!(key in sent), `${preset}: ${key} must never be sent`);
          if (sent.tableFormat !== "gfm" && sent.tables !== false) assert.equal(sent.htmlCellLinks, true);
        }
      }
    }
  });

  it("keeps each preset meaningful under the new options", () => {
    const all: ImportOptions = { ...DEFAULT_IMPORT_OPTIONS, flattenLayout: true, scriptTags: true, tables: "pipe" };
    const text = toParseOptions({ ...all, preset: "text" });
    assert.equal(text.plain, true);
    assert.equal(text.scriptTags, false);
    assert.equal(text.images, false);
    const form = toParseOptions({ ...all, preset: "form" });
    assert.equal(form.layoutTables, "keep");
    assert.equal(form.tableFormat, undefined);
    assert.equal(form.htmlCellLinks, true);
    assert.equal(form.keepTrailingEmptyCols, true);
    assert.equal(toParseOptions({ ...all, preset: "form", tables: "html" }).htmlTables, true);
    const exam = toParseOptions({ ...all, preset: "exam" });
    assert.equal(exam.tables, false);
    assert.equal(exam.layoutTables, "visual");
    assert.equal(toParseOptions(all).layoutTables, "visual");
    assert.equal(toParseOptions({ ...all, memos: true }).memos, true);
    assert.equal(toParseOptions({ ...all, imagesInFlow: true }).imagePlacement, "flow");
    assert.equal(toParseOptions(all).imagePlacement, undefined);
  });

  it("keeps the 2.7.x notation for callers that choose none (comparison, form reading)", () => {
    assert.deepEqual({ ...PINNED_PARSE_DEFAULTS }, { layoutTables: "keep", scriptTags: false });
    const pinned = kordocParseOptions({ images: false }) as Record<string, unknown>;
    assert.equal(pinned.layoutTables, "keep");
    assert.equal(pinned.scriptTags, false);
    assert.equal(pinned.tableFormat, undefined);
    const hostile = kordocParseOptions({ ocr: true, hancomFallback: true } as never) as Record<string, unknown>;
    assert.equal(hostile.ocr, false);
    assert.equal(hostile.hancomFallback, false);
  });

  it("migrates stored options: htmlTables true becomes all HTML, everything else gets the new defaults", () => {
    assert.deepEqual(normalizeRememberedImportOptions(undefined), rememberedImportOptions(DEFAULT_IMPORT_OPTIONS));
    assert.equal(normalizeRememberedImportOptions({ htmlTables: true }).tables, "html");
    assert.equal(normalizeRememberedImportOptions({ htmlTables: false }).tables, "pipe");
    assert.equal(normalizeRememberedImportOptions({ htmlTables: true, tables: "mixed" }).tables, "mixed");
    assert.equal(normalizeRememberedImportOptions({ tables: "nonsense" }).tables, "pipe");
    assert.equal(normalizeRememberedImportOptions({ scriptTags: false }).scriptTags, false);
    assert.equal(normalizeRememberedImportOptions({ scriptTags: "yes" }).scriptTags, true);
    assert.ok(!("pages" in normalizeRememberedImportOptions({ pages: "1-3" })));
  });

  it("opens the import window with what the user chose last time", () => {
    const options = initialImportOptions({
      defaultPreset: () => "exam",
      rememberedOptions: () => ({ tables: "html", scriptTags: false, flattenLayout: true, memos: true })
    });
    assert.equal(options.preset, "exam");
    assert.equal(options.tables, "html");
    assert.equal(options.scriptTags, false);
    assert.equal(options.flattenLayout, true);
    assert.equal(options.memos, true);
    assert.equal(options.pages, "");
    assert.equal(initialImportOptions({ defaultPreset: () => undefined }).tables, "pipe");
  });
});

describe("import options (page ranges, failure texts)", () => {
  it("normalizes page ranges and rejects invalid ones", () => {
    assert.equal(normalizePageRange(""), "");
    assert.equal(normalizePageRange(" 1 - 3 , 5 "), "1-3,5");
    assert.equal(normalizePageRange("7-7"), "7");
    assert.equal(normalizePageRange("3-1"), null);
    assert.equal(normalizePageRange("0"), null);
    assert.equal(normalizePageRange("1,,2"), null);
    assert.equal(normalizePageRange("a"), null);
    assert.equal(toParseOptions({ ...DEFAULT_IMPORT_OPTIONS, pages: "2- 4" }).pages, "2-4");
    assert.equal(toParseOptions({ ...DEFAULT_IMPORT_OPTIONS, pages: "bad" }).pages, undefined);
  });

  it("offers a password only for formats Kordoc can decrypt", () => {
    assert.equal(describeImportFailure("ENCRYPTED", "hwpx").passwordHelps, true);
    assert.equal(describeImportFailure("ENCRYPTED", "hwp3").passwordHelps, true);
    const pdf = describeImportFailure("ENCRYPTED", "pdf");
    assert.equal(pdf.passwordHelps, false);
    assert.match(pdf.fix ?? "", /PDF 암호/);
    assert.equal(describeImportFailure("CORRUPTED", "hwpx").passwordHelps, false);
    assert.equal(describeImportFailure("SOMETHING_NEW").title, "문서를 읽는 중 오류가 났습니다.");
  });

  it("says kordoc's warnings in plain Korean and keeps an unknown one as kordoc wrote it", () => {
    assert.equal(describeImportWarning({ code: "SKIPPED_OLE", message: "x" }), "삽입된 개체(OLE)는 가져오지 않았습니다.");
    assert.equal(describeImportWarning({ code: "NEW_CODE", message: "kordoc says" }), "kordoc says");
  });
});
