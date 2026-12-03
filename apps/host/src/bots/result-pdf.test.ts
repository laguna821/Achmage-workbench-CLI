import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import { IeumOffice } from "../ieumoffice.ts";
import { pdfPages, resultPdf, resultPreview, retainResultLayout } from "./result-pdf.ts";

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "wb-result-pdf-check-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("whole-document PDF export", () => {
  it("uses the complete editor export for office input and rejects a partial response even when it wrote a file", async () => {
    const source = Buffer.from("fixture original");
    for (const extension of ["docx", "hwp", "hwpx", "xlsx", "pptx", "md", "html", "csv", "txt"]) {
      const root = temp();
      const run = vi.fn(async (args: string[], roots: string[]) => {
        expect(args).toEqual(["convert", expect.any(String), "--to", "pdf", "--out", expect.any(String)]);
        expect(basename(args[1]!)).toBe("document." + (extension === "txt" ? "html" : extension));
        expect(roots).toHaveLength(1);
        if (extension !== "txt") expect(readFileSync(args[1]!)).toEqual(source);
        writeFileSync(args[5]!, "only the cover");
        return { status: "partial" as const };
      });
      await expect(resultPdf({ run }, source, join(root, "보고서." + extension))).rejects.toThrow("전체 문서");
      expect(run).toHaveBeenCalledTimes(1);
    }
  });

  it("returns an actual one-page PDF for an image and rejects renamed picture bytes as an existing PDF", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP4z8DwHwyBDAYGAEbmB/mJ5gNBAAAAAElFTkSuQmCC", "base64");
    const made = await resultPdf(null, png, "image.png");
    expect(made.pages).toBe(1); expect(await pdfPages(made.bytes)).toBe(1);
    const path = join(temp(), "picture.pdf");
    writeFileSync(path, made.bytes);
    expect((await resultPreview(path))?.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    await expect(resultPdf(null, png, "preview.pdf")).rejects.toThrow();
  });

  it("retains relative Markdown images with the source used for a conversion-only retry", async () => {
    const project = temp(), cache = temp(), source = join(project, "본.md");
    const bytes = Buffer.from("![그림](그림.png)");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP4z8DwHwyBDAYGAEbmB/mJ5gNBAAAAAElFTkSuQmCC", "base64");
    writeFileSync(join(project, "그림.png"), png);
    await retainResultLayout(bytes, source, cache);
    rmSync(join(project, "그림.png"));
    await expect(resultPdf(null, bytes, source, cache)).rejects.toThrow("변환기");
    const expectedPdf = await resultPdf(null, png, "그림.png");
    const run = vi.fn(async (args: string[]) => {
      const input = args[1]!;
      expect(readFileSync(input, "utf8")).toBe("![그림](assets/그림.png)");
      expect(readFileSync(join(cache, "layout", "assets", "그림.png"))).toEqual(png);
      writeFileSync(args[5]!, expectedPdf.bytes);
      return { status: "ok" as const };
    });
    expect((await resultPdf({ run }, bytes, source, cache)).pages).toBe(1);
  });

  // Explicit opt-in: this runs the actual installed desktop in its isolated headless export mode, plus local Poppler.
  it.runIf(process.env.WORKBENCH_TEST_RESULT_PDF === "1")("creates a DOCX with the installed CLI and reads the last page of its mobile PDF", async () => {
    const dir = temp();
    const ieum = new IeumOffice(undefined, { dataDir: dir });
    const md = join(dir, "원본.md"), docx = join(dir, "요청서.docx");
    writeFileSync(md, "# HNMR 검토\n\n첫 페이지\n\nEND-OF-REPORT 마지막 근거\n");
    const made = await ieum.run(["convert", md, "--to", "docx", "--out", docx], [dir]);
    expect(made.status).toBe("ok");
    const zip = await JSZip.loadAsync(readFileSync(docx));
    const xml = await zip.file("word/document.xml")!.async("string");
    // Put one explicit page break immediately before the final text run in the document the CLI made.
    const marked = xml.replace(/<w:t\b[^>]*>END-OF-REPORT/, match => '<w:br w:type="page"/>' + match);
    expect(marked).not.toBe(xml);
    zip.file("word/document.xml", marked);
    const source = await zip.generateAsync({ type: "nodebuffer" });
    writeFileSync(docx, source);
    const full = await resultPdf(ieum, source, docx);
    expect(full.pages).toBe(2);
    const pdf = join(dir, "요청서.pdf");
    writeFileSync(pdf, full.bytes);
    const last = execFileSync("pdftotext", ["-f", "2", "-l", "2", pdf, "-"], { encoding: "utf8" });
    expect(last).toContain("END-OF-REPORT");
    expect(last.replace(/\s+/g, "")).toContain("마지막근거");
    expect(readFileSync(docx)).toEqual(source);
    if (process.env.WORKBENCH_RESULT_TEST_EVIDENCE) {
      const path = process.env.WORKBENCH_RESULT_TEST_EVIDENCE;
      writeFileSync(join(path, "two-page.docx"), source);
      writeFileSync(join(path, "two-page.pdf"), full.bytes);
      execFileSync("pdftoppm", ["-png", "-scale-to", "650", pdf, join(path, "result-page")]);
    }
  }, 210_000);
});
