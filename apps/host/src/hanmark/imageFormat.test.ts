import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { extractMetafileBitmap, metafileSize, sniffImageFormat } from "./imageFormat.ts";
import { normalizeImageBytes, UnembeddableImageError } from "./imageNormalize.ts";
import {
  AVIF_HEADER, bitmapEmf, bitmapWmf, HEIC_HEADER, HTML_PAGE, ICO_HEADER, JPEG_1X1, PNG_1X1, SVG_TEXT, TIFF_HEADER, vectorEmf, vectorWmf, WEBP_HEADER
} from "./fixtures/imageFixtures.ts";

// Ported from HanMark 3.0.1 tests/imageLoader.test.ts ("image formats (R-038)"). The loader cases are not ported:
// they test imageLoaderCore (Obsidian's Vault, file:/// and web addresses), which Workbench does not carry.
describe("image formats (R-038)", () => {
  it("reads the format from the bytes, not from a name", () => {
    assert.equal(sniffImageFormat(PNG_1X1), "png");
    assert.equal(sniffImageFormat(JPEG_1X1), "jpeg");
    assert.equal(sniffImageFormat(WEBP_HEADER), "webp");
    assert.equal(sniffImageFormat(AVIF_HEADER), "avif");
    assert.equal(sniffImageFormat(HEIC_HEADER), "heic");
    assert.equal(sniffImageFormat(TIFF_HEADER), "tiff");
    assert.equal(sniffImageFormat(SVG_TEXT), "svg");
    assert.equal(sniffImageFormat(ICO_HEADER), "ico");
    assert.equal(sniffImageFormat(vectorWmf()), "wmf");
    assert.equal(sniffImageFormat(bitmapWmf()), "wmf");
    assert.equal(sniffImageFormat(vectorEmf()), "emf");
    assert.equal(sniffImageFormat(HTML_PAGE), null);
  });

  it("measures metafiles: placeable WMF box, EMF frame, plain WMF window shape", () => {
    assert.deepEqual(metafileSize(vectorWmf(2, 1)), { width: 192, height: 96 });
    assert.deepEqual(metafileSize(vectorEmf(50, 25)), { width: 189, height: 94 });
    assert.deepEqual(metafileSize(bitmapWmf(16, 12)), { width: 600, height: 450 });
  });

  it("takes the bitmap out of a WMF or EMF that wraps one, and nothing out of a drawing", () => {
    const fromWmf = extractMetafileBitmap(bitmapWmf(16, 12));
    assert.ok(fromWmf);
    assert.equal(sniffImageFormat(fromWmf), "bmp");
    const view = new DataView(fromWmf.buffer, fromWmf.byteOffset);
    assert.deepEqual([view.getInt32(18, true), view.getInt32(22, true), view.getUint16(28, true)], [16, 12, 24]);
    assert.equal(view.getUint32(2, true), fromWmf.byteLength);
    const fromEmf = extractMetafileBitmap(bitmapEmf(16, 12));
    assert.ok(fromEmf);
    assert.equal(sniffImageFormat(fromEmf), "bmp");
    assert.equal(extractMetafileBitmap(vectorWmf()), null);
    assert.equal(extractMetafileBitmap(vectorEmf()), null);
  });

  it("normalizes every format a note or an import can carry, or says what to do", async () => {
    const drawn: string[] = [];
    const rasterize = async (_data: Uint8Array, format: string) => { drawn.push(format); return { data: PNG_1X1, mime: "image/png" }; };
    assert.equal((await normalizeImageBytes({ data: PNG_1X1 }, rasterize)).contentType, "image/png");
    assert.equal((await normalizeImageBytes({ data: JPEG_1X1 }, rasterize)).contentType, "image/jpeg");
    for (const source of [WEBP_HEADER, AVIF_HEADER, SVG_TEXT, ICO_HEADER]) {
      assert.equal((await normalizeImageBytes({ data: source }, rasterize)).contentType, "image/png");
    }
    assert.deepEqual(drawn, ["webp", "avif", "svg", "ico"]);
    assert.equal((await normalizeImageBytes({ data: bitmapWmf(16, 12) }, rasterize)).contentType, "image/png");
    assert.equal((await normalizeImageBytes({ data: bitmapEmf(16, 12) })).contentType, "image/bmp");
    assert.equal((await normalizeImageBytes({ data: vectorWmf() }, rasterize)).contentType, "image/wmf");
    assert.equal((await normalizeImageBytes({ data: vectorEmf() }, rasterize)).contentType, "image/emf");
    await assert.rejects(() => normalizeImageBytes({ data: TIFF_HEADER }, rasterize), /TIFF/u);
    await assert.rejects(() => normalizeImageBytes({ data: HEIC_HEADER }, rasterize), /HEIC/u);
    await assert.rejects(() => normalizeImageBytes({ data: HTML_PAGE }, rasterize), /웹 페이지/u);
    await assert.rejects(() => normalizeImageBytes({ data: WEBP_HEADER }), /WebP/u);
    await assert.rejects(() => normalizeImageBytes({ data: new Uint8Array() }, rasterize));
  });

  it("Workbench (no window): a picture it cannot draw says to bring PNG or JPEG; TIFF is a permanent refusal", async () => {
    await assert.rejects(() => normalizeImageBytes({ data: SVG_TEXT }), /SVG 그림을 PNG로 바꾸지 못했습니다: .*PNG나 JPEG로/u);
    await assert.rejects(() => normalizeImageBytes({ data: TIFF_HEADER }), (error: unknown) => error instanceof UnembeddableImageError);
  });
});
