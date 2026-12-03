import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Artifact, WorkflowRun } from "@workbench/contracts";
import { PDFDocument } from "../../../../vendor/ieumoffice/node_modules/pdf-lib/cjs/index.js";
import { pdfPages } from "../bots/result-pdf.ts";
import { ResultStore } from "../bots/result-store.ts";
import type { ChannelMessage, ChannelReach } from "./core.ts";
import { ResultDelivery } from "./result-delivery.ts";
import { ChannelStore } from "./store.ts";
import type { ChannelAdapter } from "./types.ts";

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

async function twoPages() {
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("HNMR draft");
  pdf.addPage().drawText("Final observation on the last page");
  return Buffer.from(await pdf.save());
}

function rig(name: string, bytes: Buffer, kind: "slack" | "telegram" = "slack") {
  const dir = mkdtempSync(join(tmpdir(), "wb-result-files-"));
  const root = join(dir, "works", "hnmr");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, name), bytes);
  const database = join(dir, "state.sqlite");
  let db = new DatabaseSync(database);
  let channels = new ChannelStore(db);
  let store = new ResultStore(db);
  const binding = channels.addBinding({ kind, botId: "bot", chatId: "chat", userId: "person", displayName: "Test person" });
  const run = { id: "r1", workId: "project", steps: [{ id: "step-1", kind: "work", state: "verified",
    outputs: [{ path: name, artifactId: null, revision: null, sha256: sha(bytes), handover: false }] }] } as unknown as WorkflowRun;
  const messages: { key: string; message: ChannelMessage; bytes?: Buffer }[] = [];
  const to = kind === "slack" ? { thread: "10.12" } : { thread: "5", replyTo: "11" };
  const gate = { unknownPart: "", heldPart: "", secrets: [] as string[] };
  const reach = {
    sent: (key: string) => channels.outbox(key)?.state ?? null,
    say: async (id: string, key: string, message: ChannelMessage) => {
      if (gate.heldPart && key.endsWith(":" + gate.heldPart)) return null;
      if (!channels.owe(key, { bindingId: id }) || !channels.begin(key)) return null;
      const file = message.files?.[0];
      messages.push({ key, message, ...(file ? { bytes: readFileSync(file.path) } : {}) });
      const unknown = gate.unknownPart && key.endsWith(":" + gate.unknownPart);
      channels.settle(key, unknown ? "unknown" : "sent", unknown ? null : String(messages.length));
      return unknown ? null : String(messages.length);
    },
  } as unknown as ChannelReach;
  const adapter = { kind, botId: binding.botId, limits: { uploadBytes: 2_000_000 } } as ChannelAdapter;
  const files = { find: vi.fn<() => Artifact | undefined>(() => undefined), revisionPath: vi.fn<() => string>(), coverPicture: vi.fn(() => null) };
  const makePdf = vi.fn(async (_bytes: Buffer, _location: string) => ({ bytes: await twoPages(), pages: 2 }));
  const previewPdf = vi.fn<() => Promise<Buffer | null>>(async () => null);
  const service = () => new ResultDelivery({ store, dataDir: dir, root: () => root, documents: files, makePdf, previewPdf, changed: () => {},
    stored: () => gate.secrets, clean: cause => cause instanceof Error ? cause.message : String(cause) });
  let delivery = service();
  cleanups.push(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { run, gate, root, files, makePdf, previewPdf, binding, messages, to,
    deliver: () => delivery.deliver(binding, adapter, reach, run, to),
    retry: (event: string) => delivery.retry(binding, adapter, reach, run, to, event),
    replySource: (messageId: string) => delivery.sourceForReply(binding.id, binding.chatId, messageId),
    replyRun: (chat: string, messageId: string) => delivery.runForReply(binding.id, chat, messageId),
    state: () => store.files(run.id)[0]!.pdf,
    interruptBeforePdfReceipt: () => vi.spyOn(store, "pdf").mockImplementationOnce(() => { throw new Error("host interrupted"); }),
    restart: () => { db.close(); db = new DatabaseSync(database); channels = new ChannelStore(db); store = new ResultStore(db); delivery = service(); },
    prune: () => channels.pruneOutbox(Date.now() + 1, Date.now() + 1),
  };
}

describe("requester's result files", () => {
  it.each(["slack", "telegram"] as const)("delivers the original bytes and a complete PDF to the %s request place", async kind => {
    const original = Buffer.from("original version");
    const r = rig("요청서.docx", original, kind);
    r.run.steps[0]!.outputs[0]!.handover = true;
    await Promise.all([r.deliver(), r.deliver()]);
    r.restart(); r.prune(); await r.deliver();
    expect(r.messages.map(m => m.message.files?.[0]?.name)).toEqual(["요청서.docx", "요청서.pdf"]);
    expect(r.messages.every(m => m.message.text === "" && m.message.files?.length === 1)).toBe(true);
    expect(r.messages.map(m => m.message.to)).toEqual([r.to, r.to]);
    expect(r.messages[0]!.bytes).toEqual(original);
    expect(await pdfPages(r.messages[1]!.bytes!)).toBe(2);
    expect(r.state()).toMatchObject({ state: "ready", pages: 2, sha256: sha(r.messages[1]!.bytes!) });
    expect(r.makePdf).toHaveBeenCalledTimes(1);
    expect(r.replyRun("chat", "2")).toBe(r.run.id);
    expect(r.replyRun("another-chat", "2")).toBeNull();
    expect(r.replySource("2")).toEqual({ runId: r.run.id, stepId: "step-1", path: "요청서.docx", sha256: sha(original) });
  });

  it("delivers a PDF original once, preserves its bytes, and never converts it", async () => {
    const original = await twoPages();
    const r = rig("result.PDF", original, "telegram");
    await r.deliver(); r.restart(); await r.deliver(); expect(await r.retry("duplicate")).toBe(0);
    expect(r.messages).toHaveLength(1);
    expect(r.messages[0]!.bytes).toEqual(original);
    expect(r.messages[0]!.message.files?.[0]).toMatchObject({ mime: "application/pdf", caption: "원본 PDF · 전체 2쪽" });
    expect(r.state()).toMatchObject({ state: "original", pages: 2 });
    expect(r.makePdf).not.toHaveBeenCalled();
  });

  it("a failed conversion retains its original and replays only the failed revision after a restart", async () => {
    const original = Buffer.from("first revision");
    const r = rig("기록.md", original);
    r.makePdf.mockRejectedValueOnce(new Error("변환기 응답 없음"));
    await r.deliver(); r.restart(); await r.deliver();
    expect(r.messages.map(m => m.message.files?.[0]?.name)).toEqual(["기록.md", undefined]);
    expect(r.messages[1]!.message.text).toContain("PDF 다시");
    expect(r.replySource("2")).toBeNull();
    expect(r.replyRun("chat", "2")).toBe(r.run.id);
    expect(r.state()).toEqual({ state: "failed", reason: "변환기 응답 없음" });
    writeFileSync(join(r.root, "기록.md"), "person edited the current copy");
    expect(await Promise.all([r.retry("reply-12"), r.retry("reply-12")])).toEqual([1, 0]);
    expect(r.makePdf.mock.calls.map(call => call[0])).toEqual([original, original]);
    expect(r.messages.map(m => m.message.files?.[0]?.name)).toEqual(["기록.md", undefined, "기록.pdf"]);
    // A submitted new revision at the same path has its own original hash and own PDF.
    r.run.steps[0]!.outputs[0]!.sha256 = sha(Buffer.from("person edited the current copy"));
    await r.deliver();
    expect(r.messages.slice(-2).map(m => m.message.files?.[0]?.name)).toEqual(["기록.md", "기록.pdf"]);
    expect(r.messages.at(-2)!.bytes!.toString()).toBe("person edited the current copy");
  });

  it("an unknown upload remains uncertain across cleanup and restart, and is identified to the person", async () => {
    const r = rig("notes.md", Buffer.from("original"));
    r.gate.unknownPart = "original";
    await r.deliver(); r.restart(); r.prune(); await r.deliver();
    expect(r.messages.filter(m => m.message.files?.[0]?.name === "notes.md")).toHaveLength(1);
    expect(r.messages.filter(m => m.message.files?.[0]?.name === "notes.pdf")).toHaveLength(1);
    expect(r.messages.filter(m => m.message.text.includes("전달 여부 확인이 필요"))).toHaveLength(1);
  });

  it("recovers an already rendered PDF when interrupted before the database update", async () => {
    const r = rig("보고서.docx", Buffer.from("recorded revision"));
    r.interruptBeforePdfReceipt();
    await expect(r.deliver()).rejects.toThrow("host interrupted");
    expect(r.state()).toEqual({ state: "pending" });
    expect(r.messages).toHaveLength(1);
    writeFileSync(join(r.root, "보고서.docx"), "later revision");
    r.restart();
    await r.deliver();
    expect(r.makePdf).toHaveBeenCalledTimes(1);
    expect(r.state()).toMatchObject({ state: "ready", pages: 2 });
    expect(r.messages.map(m => m.message.files?.[0]?.name)).toEqual(["보고서.docx", "보고서.pdf"]);
  });

  it("resumes a first-page preview after the complete PDF has already arrived", async () => {
    const r = rig("보고서.docx", Buffer.from("source"));
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR4nGP4z8DwHwyBDAYGAEbmB/mJ5gNBAAAAAElFTkSuQmCC", "base64");
    r.previewPdf.mockResolvedValueOnce(png);
    r.gate.heldPart = "preview";
    await r.deliver();
    expect(r.messages).toHaveLength(2);
    r.restart(); r.gate.heldPart = ""; await r.deliver(); await r.deliver();
    expect(r.messages.map(m => m.message.files?.[0]?.mime)).toEqual(["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/pdf", "image/png"]);
    expect(r.messages[2]!.message.files?.[0]?.caption).toBe("1쪽 미리보기 · 보고서.docx");
    expect(r.messages[2]!.bytes).toEqual(png);
    expect(r.previewPdf).toHaveBeenCalledTimes(1);
    expect(r.makePdf).toHaveBeenCalledTimes(1);
  });

  it("sends no file or derivative for a secret name or known secret content", async () => {
    for (const name of ["credentials.json", "ordinary.md"]) {
      const r = rig(name, Buffer.from("fixture value private-one-234"));
      r.gate.secrets = ["private-one-234"];
      await r.deliver();
      expect(r.messages.some(m => m.message.files?.length)).toBe(false);
      expect(r.makePdf).not.toHaveBeenCalled();
      expect(r.messages[0]!.message.text).not.toContain("private-one");
    }
  });

  it("fails closed on a changed untracked original, another project's document, or an unreadable fake PDF", async () => {
    const r = rig("result.md", Buffer.from("first"));
    writeFileSync(join(r.root, "result.md"), "second");
    await r.deliver();
    expect(r.messages.some(m => m.message.files?.length)).toBe(false);
    const other = rig("result.md", Buffer.from("original"));
    other.run.steps[0]!.outputs[0]!.artifactId = "other";
    other.files.find.mockReturnValue({ workId: "elsewhere", path: join(other.root, "result.md") } as Artifact);
    await other.deliver();
    expect(other.messages.some(m => m.message.files?.length)).toBe(false);
    expect(other.makePdf).not.toHaveBeenCalled();
    const counterfeit = rig("preview.pdf", Buffer.from("%PDF-1.4\npartial response"));
    await counterfeit.deliver();
    expect(counterfeit.messages[0]!.message.files?.[0]?.mime).toBe("application/octet-stream");
    expect(counterfeit.state()).toMatchObject({ state: "failed" });
    expect(counterfeit.messages.some(m => m.message.files?.some(f => f.mime === "application/pdf"))).toBe(false);
  });

  it("keeps a page preview out of the PDF slot, also when a converter returns a partial page set", async () => {
    const r = rig("보고서.docx", Buffer.from("unchanged"));
    r.makePdf.mockResolvedValueOnce({ bytes: await twoPages(), pages: 3 }).mockResolvedValueOnce({ bytes: Buffer.from("thumbnail"), pages: 1 });
    await r.deliver(); await r.retry("retry-1"); expect(await r.retry("retry-1")).toBe(0);
    expect(r.messages.map(m => m.message.files?.[0]?.name)).toEqual(["보고서.docx", undefined, undefined]);
    expect(r.state().state).toBe("failed");
  });
});
