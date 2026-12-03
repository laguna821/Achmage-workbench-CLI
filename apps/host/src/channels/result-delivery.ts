import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import type { ResultPdfState, WorkflowRun } from "@workbench/contracts";
import type { Documents } from "../artifacts.ts";
import { checkFile, insideFolder, OUTPUT_LIMITS } from "../bots/run-files.ts";
import { pdfPages, retainResultLayout, type FullPdf } from "../bots/result-pdf.ts";
import type { KeptResult, ResultSource, ResultStore } from "../bots/result-store.ts";
import type { ChannelMessage, ChannelReach, MessagePlace } from "./core.ts";
import { contentReason, needlesOf } from "./file-scan.ts";
import { blockedReason, mimeOf, type OutFile } from "./files.ts";
import type { Binding } from "./store.ts";
import type { ChannelAdapter } from "./types.ts";

type Options = {
  dataDir: string;
  store: ResultStore;
  root(workId: string): string;
  documents: Pick<Documents, "find" | "revisionPath" | "coverPicture">;
  projectChannel?(bindingId: string, chatId: string): boolean;
  makePdf(bytes: Buffer, sourcePath: string, cacheDir: string): Promise<FullPdf>;
  previewPdf?(path: string): Promise<Buffer | null>;
  stored(): string[];
  clean(error: unknown): string;
  changed(run: WorkflowRun): void;
};
type Place = { binding: Binding; adapter: ChannelAdapter; reach: ChannelReach; run: WorkflowRun; to: MessagePlace; dmRecovery?: boolean };
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Publish private cache bytes only after every byte is written. Crash leftovers are never opened as results. */
async function keep(path: string, bytes: Buffer) {
  const temporary = `${path}.${randomUUID()}.part`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

/** Files go only when the request router supplies its paired binding and original thread or reply. */
export class ResultDelivery {
  private readonly options: Options;
  private readonly working = new Map<string, Promise<void>>();
  private readonly unavailablePreviews = new Set<string>();
  constructor(options: Options) { this.options = options; }

  runForReply(bindingId: string, chatId: string, messageId: string) {
    return this.options.store.runForReply(bindingId, chatId, messageId);
  }

  sourceForReply(bindingId: string, chatId: string, messageId: string) {
    return this.options.store.sourceForReply(bindingId, chatId, messageId);
  }

  dmThread(bindingId: string, runId: string) { return this.options.store.dmThread(bindingId, runId); }

  /** The binding itself is a paired direct chat. A Slack project channel can change membership or become public. */
  async canUsePlace(binding: Binding, adapter: ChannelAdapter, to: MessagePlace): Promise<boolean> {
    if (binding.botId !== adapter.botId || binding.kind !== adapter.kind || binding.revokedAt !== null || binding.lockedAt !== null || binding.pausedAt !== null) return false;
    const target = to.chatId ?? binding.chatId;
    if (target === binding.chatId) return true;
    return binding.kind === "slack" && this.options.projectChannel?.(binding.id, target) === true &&
      await adapter.privateChannelFor?.(target, binding.userId) === true;
  }

  private dmOfferKey(bindingId: string, runId: string) { return `rfile:${bindingId}:${runId}:private-dm`; }

  private async holdAudience(place: Place) {
    const { binding, run } = place;
    if (binding.kind !== "slack" || !await this.canUsePlace(binding, place.adapter, { chatId: binding.chatId })) return;
    if (this.options.store.setAudienceHeld(binding.id, run.id, true)) this.options.changed(run);
    const key = this.dmOfferKey(binding.id, run.id);
    this.options.store.target(key, binding.id, binding.chatId, run.id, null);
    await place.reach.say(binding.id, key, { plain: true, silent: true, to: { chatId: binding.chatId },
      text: "프로젝트 채널이 나와 봇만 있는 비공개 채널인지 확인할 수 없어 결과 파일 전달을 보류했습니다. 이 DM 안내에 ‘결과 받기’라고 답하면 이 스레드로 받습니다. 원래 채널에서 받으려면 참여자와 비공개 설정, 앱의 groups:read 권한을 확인해 주세요." });
  }

  /** Change the destination only on a reply to this run's actual hold notice in the paired Slack DM. */
  async recoverToDm(binding: Binding, adapter: ChannelAdapter, reach: ChannelReach, run: WorkflowRun, repliedMessageId: string): Promise<boolean> {
    if (binding.kind !== "slack" || !await this.canUsePlace(binding, adapter, { chatId: binding.chatId }) ||
      !this.options.store.acceptDm(binding.id, run.id, binding.chatId, this.dmOfferKey(binding.id, run.id), repliedMessageId)) return false;
    this.options.changed(run);
    await this.deliver(binding, adapter, reach, run, { chatId: binding.chatId, thread: repliedMessageId });
    return true;
  }

  private destination(place: Place): Place {
    const thread = this.dmThread(place.binding.id, place.run.id);
    return thread ? { ...place, dmRecovery: true, to: { chatId: place.binding.chatId, thread } } : place;
  }

  private async serial<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const result = (this.working.get(runId) ?? Promise.resolve()).then(task);
    const tail = result.then(() => undefined, () => undefined);
    this.working.set(runId, tail);
    try { return await result; }
    finally { if (this.working.get(runId) === tail) this.working.delete(runId); }
  }

  deliver(binding: Binding, adapter: ChannelAdapter, reach: ChannelReach, run: WorkflowRun, to: MessagePlace): Promise<void> {
    return this.serial(run.id, async () => {
      for (const step of run.steps) {
        if (step.kind !== "work" || !["turn_done", "verified"].includes(step.state)) continue;
        for (const output of step.outputs) {
          if (!output.path || !output.sha256) continue;
          this.options.store.rememberFile(run.id, { stepId: step.id, path: output.path, artifactId: output.artifactId, revision: output.revision ?? null, sha256: output.sha256 });
        }
      }
      const place = this.destination({ binding, adapter, reach, run, to });
      const waiting = this.options.store.files(run.id).filter(item => !this.complete(place, item));
      if (!waiting.length) return;
      if (!await this.canUsePlace(binding, adapter, place.to)) {
        await this.holdAudience(place);
        for (const item of waiting) {
          if (item.pdf.state !== "pending") continue;
          try {
            const saved = await this.retain(place, item);
            await retainResultLayout(saved.bytes, resolve(saved.root, item.source.path), saved.dir);
          } catch { /* The pinned hash will be checked again before any delivery. */ }
        }
        return;
      }
      if (this.options.store.setAudienceHeld(binding.id, run.id, false)) this.options.changed(run);
      for (const item of waiting) await this.one(place, item, false);
    });
  }

  /** Replay just the conversion for failed revisions of this run. A repeated inbound event cannot start another attempt. */
  retry(binding: Binding, adapter: ChannelAdapter, reach: ChannelReach, run: WorkflowRun, to: MessagePlace, eventId: string): Promise<number> {
    return this.serial(run.id, async () => {
      let count = 0;
      const place = this.destination({ binding, adapter, reach, run, to });
      if (!await this.canUsePlace(binding, adapter, place.to)) { await this.holdAudience(place); return count; }
      for (const item of this.options.store.files(run.id)) {
        if (item.pdf.state !== "failed" || !this.options.store.retryPdf(item.key, JSON.stringify([binding.id, eventId]))) continue;
        await this.one(place, { ...item, pdf: { state: "pending" }, attempt: item.attempt + 1 }, true);
        count++;
      }
      return count;
    });
  }

  private async pinned(root: string, source: ResultSource, cache: string): Promise<Buffer> {
    const location = resolve(root, source.path);
    const name = basename(source.path);
    const rules = { dataDir: this.options.dataDir, allowed: [join(this.options.dataDir, "works")] };
    if (!insideFolder(root, ".", location) || blockedReason(location, name, rules)) throw new Error("메신저에 첨부할 수 없는 위치나 이름입니다.");
    const artifact = source.artifactId ? this.options.documents.find(source.artifactId) : null;
    if (artifact && blockedReason(artifact.path, name, rules)) throw new Error("메신저에 첨부할 수 없는 문서입니다.");
    const kept = await readFile(cache).catch(() => null);
    if (kept && hash(kept) === source.sha256) return kept;
    let file: string;
    if (artifact && source.revision && !artifact.removed) {
      file = this.options.documents.revisionPath(artifact.id, source.revision);
    } else {
      const checked = await checkFile(root, source.path);
      if (!checked.ok) throw new Error(checked.line);
      file = checked.abs;
    }
    if ((await stat(file)).size > OUTPUT_LIMITS.bytes) throw new Error("원본이 결과 파일 크기 한도를 넘습니다.");
    const bytes = await readFile(file);
    if (hash(bytes) !== source.sha256) throw new Error("기록된 판과 현재 파일의 내용이 다릅니다.");
    await keep(cache, bytes);
    return bytes;
  }

  private async allowed(path: string, name: string): Promise<{ allowed: boolean; opaque: boolean }> {
    const stored = this.options.stored();
    if (!stored.length) return { allowed: true, opaque: false };
    const reason = await contentReason(path, name, needlesOf(stored));
    return { allowed: reason === null || reason === "opaque", opaque: reason === "opaque" };
  }

  private key(place: Place, item: KeptResult, part: string) { return `rfile:${place.binding.id}:${item.key}:${place.dmRecovery ? "dm:" : ""}${part}`; }

  private async say(place: Place, item: KeptResult, part: string, message: Omit<ChannelMessage, "to">) {
    const key = this.key(place, item, part);
    this.options.store.target(key, place.binding.id, place.to.chatId ?? place.binding.chatId, place.run.id, message.files?.length ? item.key : null);
    const group = Boolean(place.to.chatId && place.to.chatId !== place.binding.chatId);
    const receipt = await place.reach.say(place.binding.id, key, { ...message, plain: true, silent: true, to: place.to,
      ...(group ? { privateRecipient: place.binding.userId } : {}) });
    if (!receipt && group && place.reach.sent(key) !== "sent" && !await this.canUsePlace(place.binding, place.adapter, place.to)) await this.holdAudience(place);
    return receipt;
  }

  private async file(place: Place, item: KeptResult, part: string, file: OutFile, size: number) {
    const key = this.key(place, item, part);
    if (place.reach.sent(key) === "sent") return;
    if (size > place.adapter.limits.uploadBytes) {
      await this.say(place, item, `${part}-size`, { text: `「${file.name}」은 이 메신저의 첨부 용량을 넘습니다. 원본은 프로젝트에 보관했습니다.` });
      return;
    }
    // One attachment with no preceding text. The adapter's acknowledgement then belongs to the actual file.
    const sent = await this.say(place, item, part, { text: "", files: [{ ...file, messageReceipt: true }] });
    const state = place.reach.sent(key);
    if (!sent && (state === "unknown" || state === "undeliverable")) {
      const line = state === "unknown" ? "전달 여부 확인이 필요합니다. 중복될 수 있어 다시 보내지 않았습니다." : "메신저에서 파일 첨부를 받지 않았습니다.";
      await this.say(place, item, `${part}-${state}`, { text: `「${file.name}」 ${line}` });
    }
  }

  private async preparePdf(item: KeptResult, bytes: Buffer, location: string, dir: string): Promise<ResultPdfState> {
    if (item.pdf.state === "failed") return item.pdf;
    try {
      if (extname(location).toLowerCase() === ".pdf")
        return { state: "original", sha256: item.source.sha256, pages: await pdfPages(bytes) };
      const path = join(dir, "mobile.pdf");
      const cached = await readFile(path).catch(() => null);
      if (cached) {
        const sha256 = hash(cached);
        if (item.pdf.state === "ready" && item.pdf.sha256 === sha256) return item.pdf;
        // An interrupted host can leave a complete atomic file before the matching SQLite commit.
        if (item.pdf.state === "pending") {
          const pages = await pdfPages(cached).catch(() => null);
          if (pages) return { state: "ready", sha256, pages };
        }
      }
      const made = await this.options.makePdf(bytes, location, dir);
      const pages = await pdfPages(made.bytes);
      if (pages !== made.pages) throw new Error("변환기가 보고한 쪽 수가 실제 PDF와 다릅니다.");
      await keep(path, made.bytes);
      return { state: "ready", sha256: hash(made.bytes), pages };
    } catch (error) {
      return { state: "failed", reason: this.options.clean(error).slice(0, 240) };
    }
  }

  private complete(place: Place, item: KeptResult): boolean {
    const originalSent = place.reach.sent(this.key(place, item, "original")) === "sent";
    const previewDone = this.unavailablePreviews.has(item.key) || place.reach.sent(this.key(place, item, "preview")) === "sent";
    return originalSent && (item.pdf.state === "original" ||
      (item.pdf.state === "ready" && (item.pdf.pages < 2 || previewDone) && place.reach.sent(this.key(place, item, "pdf")) === "sent") ||
      (item.pdf.state === "failed" && place.reach.sent(this.key(place, item, `failed-${item.attempt}`)) === "sent"));
  }

  private async retain(place: Place, item: KeptResult) {
    const { source } = item;
    const artifact = source.artifactId ? this.options.documents.find(source.artifactId) : null;
    if (artifact && artifact.workId !== place.run.workId) throw new Error("다른 프로젝트의 문서입니다.");
    const dir = join(this.options.dataDir, "channels", "result-files", item.key);
    const original = join(dir, "source");
    const root = this.options.root(place.run.workId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return { dir, original, root, bytes: await this.pinned(root, source, original) };
  }

  private async one(place: Place, item: KeptResult, pdfOnly: boolean) {
    const { source } = item;
    const name = basename(source.path);
    const originalSent = place.reach.sent(this.key(place, item, "original")) === "sent";
    let retained: Awaited<ReturnType<ResultDelivery["retain"]>>;
    try {
      retained = await this.retain(place, item);
    } catch (error) {
      await this.say(place, item, "source-held", { text: `「${name}」의 기록된 원본을 첨부하지 못했습니다. ${this.options.clean(error)}` });
      return;
    }
    const { root, dir, original, bytes } = retained;
    const pdfPath = join(dir, "mobile.pdf");
    const checked = await this.allowed(original, name);
    if (!checked.allowed) {
      await this.say(place, item, "held", { text: `「${name}」은 첨부 내용 검사에서 보류했습니다. 원본은 프로젝트에 보관했습니다.` });
      return;
    }
    const opaque = checked.opaque ? " · 내부 일부는 비밀 검사 범위 밖" : "";
    const isPdf = extname(name).toLowerCase() === ".pdf";
    if (!isPdf && !pdfOnly && !originalSent) {
      await this.file(place, item, "original", { path: original, name, mime: mimeOf(name), asDocument: true, caption: `원본 · ${name}${opaque}` }, bytes.length);
    }

    const pdf = await this.preparePdf(item, bytes, resolve(root, source.path), dir);
    if (JSON.stringify(pdf) !== JSON.stringify(item.pdf)) {
      this.options.store.pdf(item.key, pdf);
      this.options.changed(place.run);
    }
    if (isPdf && !originalSent && !pdfOnly) {
      const valid = pdf.state === "original";
      await this.file(place, item, "original", { path: original, name, asDocument: true,
        mime: valid ? "application/pdf" : "application/octet-stream",
        caption: valid ? `원본 PDF · 전체 ${pdf.pages}쪽${opaque}` : "원본 · PDF 형식 확인 실패" }, bytes.length);
    }
    if (pdf.state === "failed") {
      await this.say(place, item, `failed-${item.attempt}`, { text: `「${name}」의 원본은 보관했습니다. 전체 PDF를 준비하지 못했습니다. ${pdf.reason}\n이 대화에서 ‘PDF 다시’라고 쓰면 이 판의 PDF 변환만 다시 합니다.` });
      return;
    }
    if (pdf.state !== "ready") return;
    const stem = basename(name, extname(name));
    const pdfName = stem + ".pdf";
    const scanned = await this.allowed(pdfPath, pdfName);
    if (!scanned.allowed) {
      await this.say(place, item, "pdf-held", { text: `「${pdfName}」은 첨부 내용 검사에서 보류했습니다.` });
      return;
    }
    await this.file(place, item, "pdf", { path: pdfPath, name: pdfName, mime: "application/pdf",
      caption: `휴대폰용 전체 PDF · ${pdf.pages}쪽${scanned.opaque ? " · 내부 일부는 비밀 검사 범위 밖" : ""}` }, (await stat(pdfPath)).size);
    if (pdf.pages >= 2 && !this.unavailablePreviews.has(item.key) && place.reach.sent(this.key(place, item, "preview")) !== "sent" && place.reach.sent(this.key(place, item, "pdf")) === "sent")
      await this.preview(place, item, dir, name, stem);
  }

  private async preview(place: Place, item: KeptResult, dir: string, name: string, stem: string) {
    const { source } = item;
    try {
      const artifact = source.artifactId ? this.options.documents.find(source.artifactId) : null;
      let preview = artifact && source.revision ? this.options.documents.coverPicture(artifact, source.revision)?.file : null;
      if (!preview || !/\.(png|svg)$/i.test(preview)) {
        preview = join(dir, "preview.png");
        if (!(await stat(preview).catch(() => null))?.isFile()) {
          const png = await this.options.previewPdf?.(join(dir, "mobile.pdf"));
          if (!png) { this.unavailablePreviews.add(item.key); return; }
          await keep(preview, png);
        }
      }
      const previewName = stem + " 1쪽 미리보기" + extname(preview);
      if ((await this.allowed(preview, previewName)).allowed)
        await this.file(place, item, "preview", { path: preview, name: previewName, mime: mimeOf(previewName), caption: `1쪽 미리보기 · ${name}` }, (await stat(preview)).size);
    } catch {
      // The full PDF is already present. Retry a failed optional renderer after a gateway restart.
      this.unavailablePreviews.add(item.key);
    }
  }
}
