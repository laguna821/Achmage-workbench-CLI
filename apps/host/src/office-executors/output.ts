import { mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { OfficeOutputPlan } from "../../../../packages/contracts/src/office-output.ts";
import type { OfficeBinding, OfficeSessions } from "../office-sessions.ts";
import type { Documents } from "../artifacts.ts";
import { OfficeOutputs } from "../office-output.ts";
import { HttpError } from "../errors.ts";
import { OfficeImageOutputs } from "../office-image-output.mjs";
import { pdfImageOutputs } from "../pdf-image-output.mjs";

type Pending = { format: string; revision: number; name: string; longJob: boolean; plan?: OfficeOutputPlan; question: string; cancelled: boolean };
const invalid = () => new HttpError(400, "office_executor_output", "문서 결과의 저장 요청을 확인해 주세요.");
/** `결과.md`, 2 → `결과 (2).md` (0.6.4 D4: a new name beside the document instead of overwriting). */
const numbered = (name: string, n: number) => { const ext = extname(name); return `${name.slice(0, name.length - ext.length)} (${n})${ext}`; };
/** A renderer cannot select a filesystem destination itself. The same durable
 * transcript question supplies the human-selected path and overwrite decision. */
export class OfficeExecutorOutputs {
  private readonly pending = new Map<string, Pending>();
  private readonly plans = new Map<string, { turnId: string; plan: OfficeOutputPlan }>();
  private readonly documents: Documents;
  private readonly sessions: OfficeSessions;
  private readonly outputs: OfficeOutputs;
  private readonly images: OfficeImageOutputs;
  private readonly folders = new Map<string, { turnId: string; pdf: boolean }>();
  private readonly folderRequests = new Map<string, { identity: string; result: Promise<{ id: string }> }>();
  constructor(documents: Documents, sessions: OfficeSessions, outputs: OfficeOutputs) {
    this.documents = documents; this.sessions = sessions; this.outputs = outputs; this.images = new OfficeImageOutputs(documents);
  }
  close() { void this.images.close().catch(() => {}); }
  confirmNative(binding: OfficeBinding, turnId: string, request: Record<string, unknown>) {
    const run = this.sessions.requireRun(binding, turnId);
    if (typeof request.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(request.requestId) || request.kind !== "print") throw invalid();
    // 0.6.4 D4: 전체 접근 prints at once (one line says so); 자동 / 묻기 ask as before.
    const answer = this.sessions.question(run, { turnId, id: "print_" + request.requestId, prompt: "이 문서의 시스템 인쇄 창을 열까요? 인쇄 창을 닫을 때까지 작업을 유지합니다." }, { line: "인쇄를 보냈습니다." });
    return answer.decision === null ? { pending: true } : { accepted: answer.decision === "accept" };
  }
  async imageAction(binding: OfficeBinding, turnId: string, request: Record<string, unknown>) {
    const run = this.sessions.requireRun(binding, turnId), pdf = String(request.action).startsWith("pdf-");
    const store = pdf ? pdfImageOutputs(this.documents) : this.images;
    if (request.action === "images-prepare" || request.action === "pdf-images-prepare") {
      if (typeof request.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(request.requestId) || typeof request.name !== "string" || request.name.length > 200 || typeof request.revision !== "number") throw invalid();
      const key = turnId + ":" + request.requestId, identity = JSON.stringify([pdf, request.revision, request.name]);
      const prior = this.folderRequests.get(key);
      if (prior) { if (prior.identity !== identity) throw invalid(); return prior.result; }
      // 0.6.4 D4: 전체 접근 saves into an images folder beside the document (made when missing), said in one line.
      if (this.sessions.fullAccess(run.sessionId)) mkdirSync(join(dirname(this.documents.get(binding.artifactId).path), "images"), { recursive: true });
      const answer = this.sessions.question(run, { turnId, id: "images_" + request.requestId,
        prompt: "문서 그림을 저장할 상위 폴더를 선택해 주세요. 기존 파일을 바꾸지 않고 새 결과 폴더를 만듭니다.",
        fields: [{ id: "path", prompt: "상위 폴더 경로 (빈칸이면 원본 문서의 폴더)", required: false }] }, { response: { path: "images" }, line: "그림은 문서 옆 images 폴더에 저장했습니다." });
      if (answer.decision === null) return { pending: true };
      if (answer.decision !== "accept") return null;
      const path = answer.response?.path;
      if (path !== undefined && typeof path !== "string") throw invalid();
      const result = store.prepare(binding.artifactId, request.revision, path?.trim() || ".", request.name, run.lease.access).then(plan => {
        this.folders.set(plan.id, { turnId, pdf });
        run.controller.signal.addEventListener("abort", () => {
          this.folders.delete(plan.id);
          void (pdf ? pdfImageOutputs(this.documents).prune() : this.images.reconcile()).catch(() => {});
        }, { once: true });
        return plan;
      });
      this.folderRequests.set(key, { identity, result });
      return result;
    }
    const owned = typeof request.id === "string" ? this.folders.get(request.id) : undefined;
    if (!owned || owned.turnId !== turnId || owned.pdf !== pdf) throw invalid();
    const id = request.id as string;
    if (request.action === "images-write") {
      if (typeof request.page !== "number" || typeof request.base64 !== "string") throw invalid();
      return this.images.write(binding.artifactId, id, request.page, request.base64, run.lease.access);
    }
    if (request.action === "pdf-images-write") return pdfImageOutputs(this.documents).write(binding.artifactId, id, request, run.lease.access);
    if (request.action !== "images-finish" && request.action !== "pdf-images-finish") throw invalid();
    if (typeof request.success !== "boolean") throw invalid();
    const result = await store.finish(binding.artifactId, id, request.success, run.lease.access);
    if (result.path) this.sessions.executionNote(binding, turnId, "images:" + id, "그림 출력 완료\n" + result.path);
    this.folders.delete(id);
    return result;
  }
  prepare(binding: OfficeBinding, turnId: string, request: Record<string, unknown>) {
    const run = this.sessions.requireRun(binding, turnId);
    if (typeof request.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(request.requestId)) throw invalid();
    const key = turnId + ":" + request.requestId;
    let entry = this.pending.get(key);
    if (!entry) {
      const artifact = this.documents.get(binding.artifactId);
      if (typeof request.format !== "string" || !["hwp", "hwpx", "pdf", "docx", "odt", "pptx", "xlsx", "xlsm", "md", "markdown", "html", "htm", "xmind", "epub"].includes(request.format)
        || !Number.isSafeInteger(request.revision) || Number(request.revision) < 1 || Number(request.revision) > artifact.revision) throw invalid();
      const name = typeof request.defaultName === "string" && request.defaultName.trim() && request.defaultName.length <= 4096
        ? request.defaultName : basename(artifact.path, extname(artifact.path)) + "-결과." + request.format;
      entry = { format: request.format, revision: Number(request.revision), name, longJob: request.longJob === true, question: "output_" + request.requestId, cancelled: false };
      this.pending.set(key, entry);
      const captured = entry;
      run.controller.signal.addEventListener("abort", () => {
        if (captured.plan) { this.outputs.cancel(binding.artifactId, captured.plan.id, run.lease.access); this.plans.delete(captured.plan.id); }
        this.pending.delete(key);
      }, { once: true });
    }
    if (entry.cancelled) return null;
    // 0.6.4 D4: 전체 접근 — beside the document under its default name, or a new name when that file exists (never
    // overwritten); one line says where. 자동 / 묻기 ask for the place and the overwrite as before.
    if (this.sessions.fullAccess(run.sessionId)) {
      if (!entry.plan) {
        const name = basename(entry.name);
        let plan = this.outputs.prepare(binding.artifactId, entry.revision, name, run.lease.access, entry.longJob);
        const renamed = plan.exists;
        for (let n = 2; plan.exists && n <= 99; n++) {
          this.outputs.cancel(binding.artifactId, plan.id, run.lease.access);
          plan = this.outputs.prepare(binding.artifactId, entry.revision, numbered(name, n), run.lease.access, entry.longJob);
        }
        if (plan.exists) { this.outputs.cancel(binding.artifactId, plan.id, run.lease.access); throw new HttpError(409, "output_exists", "같은 이름의 결과 파일이 너무 많습니다. 저장할 이름을 정해 다시 요청해 주세요."); }
        entry.plan = { id: plan.id, path: plan.path, format: plan.format, replace: false, longJob: entry.longJob };
        this.plans.set(plan.id, { turnId, plan: entry.plan });
        this.sessions.executionNote(binding, turnId, "output-place:" + entry.question, (renamed ? "같은 이름이 있어 새 이름으로 저장했습니다: " : "결과 파일은 문서 옆에 저장했습니다: ") + plan.path);
      }
      return entry.plan;
    }
    const answer = this.sessions.question(run, { turnId, id: entry.question,
      prompt: "결과 파일의 저장 위치를 선택해 주세요. 원본 옆의 기본 이름: " + entry.name,
      fields: [{ id: "path", prompt: "파일 이름 또는 전체 경로 (빈칸이면 위 기본 이름)", required: false }] });
    if (answer.decision === null) return { pending: true };
    if (answer.decision !== "accept") { entry.cancelled = true; return null; }
    if (!entry.plan) {
      const selected = answer.response?.path;
      if (selected !== undefined && typeof selected !== "string") throw invalid();
      const plan = this.outputs.prepare(binding.artifactId, entry.revision, selected?.trim() || entry.name, run.lease.access, entry.longJob);
      entry.plan = { id: plan.id, path: plan.path, format: plan.format, replace: false, longJob: entry.longJob };
      this.plans.set(plan.id, { turnId, plan: entry.plan });
      if (plan.exists) this.sessions.question(run, { turnId, id: entry.question + "_replace", prompt: "이미 있는 파일을 바꿀까요? 이전 파일은 백업합니다.\n" + plan.path });
    }
    const replaceId = "office-question:" + turnId + ":" + entry.question + "_replace";
    if (this.sessions.observe(run, turnId).items.some(item => item.id === replaceId)) {
      const replace = this.sessions.question(run, { turnId, id: entry.question + "_replace" });
      if (replace.decision === null) return { pending: true };
      if (replace.decision !== "accept") { this.cancel(binding, turnId, entry.plan.id); entry.cancelled = true; return null; }
      entry.plan.replace = true;
    }
    return entry.plan;
  }
  cancel(binding: OfficeBinding, turnId: string, planId: string) {
    const run = this.sessions.requireRun(binding, turnId), owned = this.plans.get(planId);
    if (!owned || owned.turnId !== turnId) return;
    this.outputs.cancel(binding.artifactId, planId, run.lease.access); this.plans.delete(planId);
    for (const entry of this.pending.values()) if (entry.plan?.id === planId) entry.cancelled = true;
  }
  cancelPreparation(binding: OfficeBinding, turnId: string, requestId: string) {
    this.sessions.requireRun(binding, turnId);
    const entry = this.pending.get(turnId + ":" + requestId);
    if (!entry) return;
    entry.cancelled = true;
    if (entry.plan) this.cancel(binding, turnId, entry.plan.id);
    for (const suffix of ["", "_replace"]) {
      const id = "office-question:" + turnId + ":" + entry.question + suffix;
      const item = this.sessions.observe(binding, turnId).items.find(item => item.id === id);
      if (item?.kind === "approval" && item.decision === null) this.sessions.answerQuestion(binding.sessionId, id, "decline");
    }
  }
  async commit(binding: OfficeBinding, turnId: string, planId: string, bytes: Buffer, sourceRevision?: number, generatedId?: string) {
    const run = this.sessions.requireRun(binding, turnId), owned = this.plans.get(planId);
    if (!owned || owned.turnId !== turnId) throw invalid();
    const result = await this.outputs.commit(binding.artifactId, planId, bytes, owned.plan.replace, run.lease.access, sourceRevision, generatedId);
    this.sessions.executionNote(binding, turnId, "output:" + planId, "문서 결과 저장 완료\n" + result.path);
    return { path: result.path, artifactId: result.artifact?.id ?? null };
  }
}
