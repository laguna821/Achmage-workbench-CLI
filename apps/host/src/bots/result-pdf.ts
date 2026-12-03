import { access, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { PDFDocument } from "../../../../vendor/ieumoffice/node_modules/pdf-lib/cjs/index.js";
import type { IeumOffice } from "../ieumoffice.ts";
import { prepareTextCopy } from "../office-text-copy.ts";

export type FullPdf = { bytes: Buffer; pages: number };
const OFFICE_INPUTS = new Set([".md", ".markdown", ".html", ".htm", ".docx", ".pptx", ".xlsx", ".xlsm", ".xls", ".csv", ".hwp", ".hwpx", ".odt"]);
const TEXT_LAYOUT_INPUTS = new Set([".md", ".markdown", ".html", ".htm"]);
const MAX_PDF_BYTES = 200_000_000;

/** Parse the actual page tree. A preview, an empty response or a partial CLI result cannot stand in for the PDF. */
export async function pdfPages(bytes: Buffer): Promise<number> {
  if (bytes.length > MAX_PDF_BYTES || !bytes.subarray(0, 1024).includes(Buffer.from("%PDF-")) ||
    !bytes.subarray(-4096).includes(Buffer.from("%%EOF"))) throw new Error("완성된 PDF 파일을 읽을 수 없습니다.");
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: true });
  const pages = pdf.getPageCount();
  if (!pages || pages > 20_000) throw new Error("PDF의 전체 쪽 수를 확인할 수 없습니다.");
  return pages;
}

function textPage(bytes: Buffer): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return '<!doctype html><meta charset="utf-8"><style>pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12pt/1.6 sans-serif}</style><pre>' +
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "</pre>";
}

/** Keep relocated text and its local assets together so a retry uses the same illustrations and stylesheet. */
async function textInput(source: Buffer, location: string, ext: string, directory: string, persist: boolean): Promise<string> {
  const kind = [".md", ".markdown"].includes(ext) ? "markdown" : "html";
  const name = "document" + ext;
  const folder = persist ? join(directory, "layout") : directory;
  const input = join(folder, name);
  if (persist && await access(input).then(() => true, () => false)) return input;
  const staging = persist ? await mkdtemp(join(directory, ".layout-")) : directory;
  try {
    const target = join(staging, name);
    const page = await prepareTextCopy(location, target, source.toString("utf8"), kind);
    await writeFile(target, page.text, { mode: 0o600 });
    if (persist) await rename(staging, folder);
    return input;
  } finally {
    if (persist) await rm(staging, { recursive: true, force: true });
  }
}

export async function retainResultLayout(source: Buffer, location: string, cacheDir: string): Promise<void> {
  const ext = extname(location).toLowerCase();
  if (TEXT_LAYOUT_INPUTS.has(ext)) await textInput(source, location, ext, cacheDir, true);
}

export async function resultPreview(path: string): Promise<Buffer | null> {
  const bytes = await readFile(path);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const page = doc.getPage(0);
  const crop = page.getCropBox();
  const turned = Math.abs(page.getRotation().angle % 180) === 90;
  const width = turned ? crop.height : crop.width;
  const height = turned ? crop.width : crop.height;
  if (width <= 0 || height <= 0) return null;
  const { queryPdf } = await import("../pdf-ops.mjs");
  const result = await queryPdf(bytes, "preview-png", {
    pageIndex: 0, clip: { x: 0, y: 0, width, height }, pxWidth: Math.max(1, Math.round(960 * width / Math.max(width, height))),
    rotate: 0, excludeRects: [],
  }) as { png: string } | null;
  return result ? Buffer.from(result.png, "base64") : null;
}

/** Leave the original bytes alone. The installed editor lays out the full document without a page range. */
export async function resultPdf(ieum: Pick<IeumOffice, "run"> | null, source: Buffer, location: string, cacheDir?: string): Promise<FullPdf> {
  const ext = extname(location).toLowerCase();
  if (ext === ".pdf") return { bytes: source, pages: await pdfPages(source) };
  if ([".png", ".jpg", ".jpeg"].includes(ext)) {
    const pdf = await PDFDocument.create();
    const image = ext === ".png" ? await pdf.embedPng(source) : await pdf.embedJpg(source);
    const scale = Math.min(1, 14400 / Math.max(image.width, image.height));
    const { width, height } = image.scale(scale);
    pdf.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    return { bytes: Buffer.from(await pdf.save()), pages: 1 };
  }
  const plain = ext === ".txt" || ext === ".json";
  if (!plain && !OFFICE_INPUTS.has(ext)) throw new Error("이 파일 형식의 전체 PDF 변환기를 찾지 못했습니다.");
  const dir = await mkdtemp(join(tmpdir(), "workbench-result-pdf-"));
  try {
    let input = join(dir, "document" + (plain ? ".html" : ext));
    if (plain) {
      await writeFile(input, textPage(source), { mode: 0o600 });
    } else if (TEXT_LAYOUT_INPUTS.has(ext)) {
      input = await textInput(source, location, ext, cacheDir ?? dir, Boolean(cacheDir));
    } else {
      await writeFile(input, source, { mode: 0o600 });
    }
    if (!ieum) throw new Error("이음오피스 PDF 변환기를 찾지 못했습니다.");
    const output = join(dir, "document.pdf");
    const result = await ieum.run(["convert", input, "--to", "pdf", "--out", output], [...new Set([dirname(input), dir])]);
    if (result.status !== "ok") throw new Error("이음오피스가 전체 문서의 PDF 변환을 완료하지 못했습니다.");
    if ((await stat(output)).size > MAX_PDF_BYTES) throw new Error("변환된 PDF가 200 MB를 넘습니다.");
    const bytes = await readFile(output);
    return { bytes, pages: await pdfPages(bytes) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
