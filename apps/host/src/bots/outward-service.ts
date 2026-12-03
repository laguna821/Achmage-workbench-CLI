import { createHash, randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import {
  CARD_CHANGED, CARD_PLACE_LABEL, OUTWARD_DRAFT_FIRST, OUTWARD_KIND_LABEL, OUTWARD_LIMITS, OUTWARD_NOT_HERE, outwardPointer,
  type CardPlace, type OutwardAttachment, type OutwardDraft, type OutwardHandoff, type PersonCard, type Session, type Team, type Work,
} from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { checkFile } from "./run-files.ts";
// Review F1: the one secret-file scan every other file to a chat passes (channels/file-scan.ts, read only; it sends nothing).
import { needlesOf, withheld } from "../channels/file-scan.ts";
import { ToolRefusal, type RunService } from "./run-service.ts";
import { line } from "./run-text.ts";
import type { OutwardStore } from "./outward-store.ts";
import { attachmentOf, awaitedReply, declinedRequest, draftHash, draftedAnswer, handoffOf, outwardCard, readDraft, rewriteRequest, sentRequest, toLine } from "./outward-text.ts";

// 초안은 AI, 보내는 것은 나 (0.5.8 unit 53b; plan C4, § 5.10 「초안 보내기」, HC-07 / 22 / 23).
//
// - A member DRAFTS (`workbench-team draft`, `draft()`) only while its step is in flight (checked before anything is
//   copied). The JSON is read by rule (outward-text.ts `readDraft`); every attachment is checked inside the project
//   (run-files.ts `checkFile`: real path inside, regular file, hashed), must be no link and reach no other real path
//   (review F4), may not be a place the fixed deny list keeps engines out of (read or write; review F1), and is COPIED
//   (read-only) into the gateway's own folder and scanned for stored secrets with the chat's scan (review F1: a hit is
//   named on the card and in the journal and never goes to a messenger). Every later use of a copy checks its HASH again
//   (review F6); copies are removed when the draft closes. The step then waits on the card.
// - The person decides through the cards' ONE function (card-service.ts `decideFrom`, place written by the route or the
//   adapter): 「내가 보낸다」 hands the draft over (the card turns into the quiet follow-up 「보냈음」 / 「아직」, with the
//   hand-off: a mailto link when it fits, the body to copy, the files); 「고쳐서 다시」 sends one line to the member (a new
//   revision follows); 「보내지 않기」. Every decision is bound to the card's revision (the draft's hash, its phase).
// - Nothing here sends anything: no network, no program, no messenger send (outward-never-sends.test.ts checks the
//   source). The journal says "사람이 보냄" only after the PERSON pressed 「보냈음」, with the place.

export type OutwardServiceOptions = {
  store: OutwardStore;
  runs: RunService;
  works: () => ReadonlyMap<string, Work>;
  sessions: () => ReadonlyMap<string, Session>;
  team: (teamId: string) => Team | null;
  scrub: (text: string) => string;
  /** The gateway's own folder for the attachments' copies (never writable by an engine under a grant: the data folder). */
  filesDir: string;
  /** A project document by path (its name and 판) for an attachment's name. */
  documentAt?: (workId: string, path: string) => { name: string; revision: number } | null;
  /** A card changed (the screens and the messenger look again). */
  changed?: (draft: OutwardDraft) => void;
  now?: () => number;
  /** Review F1: the stored secret values (the credential store's), for the scan of every attachment copy. */
  stored?: () => string[];
  /** Review F1: why the fixed deny list keeps engines out of this real path (read or write), or null. */
  denied?: (realPath: string, project: string) => string | null;
};

export class OutwardService {
  private readonly options: OutwardServiceOptions;

  constructor(options: OutwardServiceOptions) { this.options = options; }

  set stored(value: (() => string[]) | undefined) { this.options.stored = value; }
  set denied(value: ((realPath: string, project: string) => string | null) | undefined) { this.options.denied = value; }

  private now() { return this.options.now?.() ?? Date.now(); }

  // ── the member's tool ───────────────────────────────────────────────────────────────────────

  /** `workbench-team draft`: a new draft (or the next revision of the step's draft); the step waits on the person's card. */
  async draft(sessionId: string, input: string): Promise<string> {
    const session = this.options.sessions().get(sessionId);
    if (!session?.teamMember) throw new ToolRefusal("프로젝트 팀원 대화에서만 쓸 수 있습니다.");
    const work = this.options.works().get(session.workId);
    if (!work) throw new ToolRefusal("이 대화의 프로젝트를 찾지 못했습니다.");
    const parsed = readDraft(input, this.options.scrub);
    // Review F6: nothing is copied unless the member's step is in flight (the only time a draft can be made).
    this.options.runs.assertInFlight(sessionId);
    const attachments: OutwardAttachment[] = [];
    const problems: string[] = [];
    const scanned: { path: string; name: string; mime: string; real: string }[] = [];
    let total = 0;
    let realRoot = work.cwd;
    try { realRoot = realpathSync(work.cwd); } catch { /* checkFile says it */ }
    for (const given of parsed.attachments) {
      const checked = await checkFile(work.cwd, given);
      if (!checked.ok) { problems.push(`${line(checked.path, 200)}: ${checked.line}`); continue; }
      // Review F4: the card names what it hands over — no link, and the real path is the path given.
      let link = false;
      try { link = lstatSync(join(work.cwd, checked.path)).isSymbolicLink(); } catch { link = true; }
      const realRel = relative(realRoot, checked.abs).split(sep).join("/");
      if (link || realRel !== checked.path) { problems.push(`${checked.path}: 링크를 거친 경로라 받지 않았습니다(실제 파일: 프로젝트 폴더/${realRel}). 실제 파일의 경로로 다시 올려 주세요.`); continue; }
      // Review F1: a place the fixed deny list keeps engines out of is never an attachment.
      const deny = this.options.denied?.(checked.abs, realRoot) ?? null;
      if (deny) { problems.push(`${checked.path}: 첨부할 수 없는 곳입니다(${line(deny, 200)}).`); continue; }
      const stat = statSync(checked.abs);
      total += stat.size;
      if (stat.size > OUTWARD_LIMITS.attachmentBytes) { problems.push(`${checked.path}: ${Math.floor(OUTWARD_LIMITS.attachmentBytes / 1024 / 1024)} MB보다 큽니다.`); continue; }
      if (total > OUTWARD_LIMITS.totalBytes) { problems.push(`첨부를 모두 합쳐 ${Math.floor(OUTWARD_LIMITS.totalBytes / 1024 / 1024)} MB까지입니다.`); break; }
      const doc = this.options.documentAt?.(work.id, checked.path) ?? null;
      // Review F4: the copy's own file name is the name shown.
      const name = fileName(line(doc?.name ?? basename(checked.path), 120, this.options.scrub) || "첨부", checked.path);
      const copied = this.copy(checked.abs, checked.sha256, name);
      if (!copied) { problems.push(`${checked.path}: 확인하는 동안 파일이 바뀌어 받지 않았습니다.`); continue; }
      const hard = stat.nlink > 1 ? `첨부 「${checked.path}」은 다른 이름으로도 연결된 파일입니다(하드 링크 ${stat.nlink}개). 같은 내용이 다른 곳에도 있습니다.` : null;
      attachments.push({ ...attachmentOf(name, checked.path, checked.sha256, stat.size, doc?.revision ?? null), ...(hard ? { warning: hard } : {}) });
      scanned.push({ path: copied, name: checked.path, mime: "application/octet-stream", real: copied });
    }
    if (problems.length) throw new ToolRefusal(`초안을 받지 않았습니다(첨부).\n${problems.map((entry) => `- ${entry}`).join("\n")}`);
    // Review F1: the chat's secret scan over every copy; a hit is named and kept from every messenger.
    const stored = this.options.stored?.() ?? [];
    if (stored.length && scanned.length) {
      const found = await withheld({ files: scanned, blocked: [], outside: [] }, needlesOf(stored));
      for (const held of found.held) {
        const index = scanned.findIndex((file) => file.name === held.name);
        if (index < 0) continue;
        const warning = held.reason === "secret-content" ? `이 첨부에 저장해 둔 비밀로 보이는 글이 들어 있습니다: ${held.name}` : `이 첨부를 끝까지 읽지 못해 비밀이 들어 있는지 모릅니다: ${held.name}`;
        attachments[index] = { ...attachments[index]!, secret: true, warning: [attachments[index]!.warning, warning].filter(Boolean).join(" ") };
      }
    }
    let made: OutwardDraft | null = null;
    await this.options.runs.awaitOutward(sessionId, (run, step) => {
      // The next revision of this step's draft while it is open or sent back for a rewrite; else a new draft.
      const before = this.options.store.ofStep(step.id);
      const series = before && (before.state === "open" || before.state === "rewrite") ? before : null;
      if (series?.state === "open") this.close({ ...series, state: "superseded" });
      const draft: OutwardDraft = {
        id: series?.id ?? `od-${randomBytes(9).toString("hex")}`, revision: (series?.revision ?? 0) + 1, hash: "",
        runId: run.id, stepId: step.id, workId: run.workId, sessionId,
        madeBy: { role: step.role ?? "팀원", seq: step.seq },
        kind: parsed.kind, to: parsed.to, subject: parsed.subject, body: parsed.body, format: parsed.format, attachments, reply: parsed.reply,
        state: "open", at: this.now(), handed: null, later: 0, ...(parsed.warnings.length ? { warnings: parsed.warnings } : {}),
      };
      draft.hash = draftHash(draft);
      this.options.store.add(draft);
      made = draft;
      const warnings = [...draft.attachments.flatMap((file) => (file.warning ? [file.warning] : [])), ...(draft.warnings ?? [])];
      return { draftId: draft.id, revision: draft.revision, fact: { kind: "drafted", role: draft.madeBy.role, seq: draft.madeBy.seq, what: OUTWARD_KIND_LABEL[draft.kind], to: toLine(draft.to), subject: draft.subject, revision: draft.revision, ...(warnings.length ? { warnings } : {}) } };
    });
    this.options.changed?.(made!);
    return draftedAnswer(made!);
  }

  /** The attachment's copy in the gateway's folder (by content), checked against the hash taken from the project file. */
  private copy(real: string, sha256: string, name: string): string | null {
    const dir = join(this.options.filesDir, sha256.slice(0, 32));
    const target = join(dir, name);
    try {
      if (statSync(target, { throwIfNoEntry: false })?.isFile() && hashOf(target) === sha256) return target;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = `${target}.${randomBytes(4).toString("hex")}.part`;
      copyFileSync(real, temp);
      if (hashOf(temp) !== sha256) { rmSync(temp, { force: true }); return null; }
      chmodSync(temp, 0o400);
      renameSync(temp, target);
      return target;
    } catch { return null; }
  }

  /** Hashes of copies by (path, inode, size, mtime, ctime): any write to a copy changes the key and the hash is taken again. */
  private readonly hashes = new Map<string, string>();

  /**
   * The copies of a draft's attachments (absolute), in order, each whose HASH still is the draft's (review F6: checked at
   * every use — the card, 「내가 보낸다」, the messenger, the hand-off); a missing or changed copy is left out.
   */
  private files(draft: OutwardDraft): OutwardHandoff["files"] {
    const out: OutwardHandoff["files"] = [];
    for (const file of draft.attachments) {
      const path = join(this.options.filesDir, file.sha256.slice(0, 32), fileName(file.name, file.path));
      try {
        const stat = statSync(path);
        const key = `${path}|${stat.ino}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}`;
        let hash = this.hashes.get(key);
        if (hash === undefined) { hash = hashOf(path); this.hashes.set(key, hash); if (this.hashes.size > 500) this.hashes.delete(this.hashes.keys().next().value!); }
        if (hash === file.sha256) out.push({ name: file.name, path, sha256: file.sha256, warning: file.warning ?? null });
      } catch { /* left out: the card says so */ }
    }
    return out;
  }

  /** A draft leaves the card (sent, declined, sent back, replaced, orphaned): its state is kept, its copies go (review F6). */
  private close(draft: OutwardDraft) {
    this.options.store.save(draft);
    const live = this.options.store.live(1000).filter((entry) => !(entry.id === draft.id && entry.revision === draft.revision));
    for (const file of draft.attachments) {
      if (live.some((entry) => entry.attachments.some((other) => other.sha256 === file.sha256))) continue;
      try { rmSync(join(this.options.filesDir, file.sha256.slice(0, 32)), { recursive: true, force: true }); } catch { /* a later close tries again */ }
    }
  }

  // ── the broker's line (grant-broker.ts `outward`) ───────────────────────────────────────────

  /** What a conversation under a grant is told when its engine tries an outside effect itself. */
  lineFor(sessionId: string): string {
    const waiting = this.options.store.waitingOf(sessionId)[0];
    if (waiting) return outwardPointer(waiting.subject || OUTWARD_KIND_LABEL[waiting.kind]);
    const session = this.options.sessions().get(sessionId);
    return session?.teamMember ? OUTWARD_DRAFT_FIRST : OUTWARD_NOT_HERE;
  }

  // ── the cards ──────────────────────────────────────────────────────────────────────────────

  /** The person's cards now: every draft revision a step waits on (open: the draft; handed: the follow-up). */
  cards(): PersonCard[] {
    const out: PersonCard[] = [];
    const runs = this.options.runs;
    for (const draft of this.options.store.live()) {
      const step = runs.outwardWaiting(draft.runId, draft.stepId, draft.id, draft.revision);
      // Review F7: the step left the wait (skipped, taken over, the run ended or was disbanded): the draft is closed.
      if (!step) { this.close({ ...draft, state: "superseded" }); continue; }
      const run = runs.run(draft.runId);
      if (run.paused) continue; // a paused run shows only its 멈춤 passage; the card comes back on 이어 가기
      const team = this.options.team(run.teamId);
      const role = step.role ?? team?.members.find((member) => member.id === step.memberId)?.name ?? "팀원";
      out.push(outwardCard({
        draft, phase: draft.state === "handed" ? "handed" : "open", work: this.options.works().get(run.workId)?.title ?? null, run: run.title,
        step: `${step.seq}단계 「${role.replace(/\s+/g, " ").slice(0, 40)}」`, earlier: draft.revision - 1, files: this.files(draft), scrub: this.options.scrub,
      }));
    }
    return out;
  }

  /**
   * A choice on an outward card (card-service.ts calls it from `decideFrom`, after checking the revision the person saw).
   * The draft must be the one the card showed and in the phase the choice belongs to; the run's step must wait on it.
   */
  async decide(card: PersonCard, choiceId: string, text: string, place: CardPlace): Promise<string> {
    const shown = card.outward;
    if (!shown) throw new HttpError(409, "card_changed", CARD_CHANGED);
    const draft = this.options.store.get(shown.draftId, shown.revision);
    const phase = draft?.state === "handed" ? "handed" : draft?.state === "open" ? "open" : null;
    if (!draft || phase !== shown.phase) throw new HttpError(409, "card_changed", CARD_CHANGED);
    const allowed = phase === "open" ? ["send", "rewrite", "decline"] : ["sent", "later", "decline"];
    if (!allowed.includes(choiceId)) throw new HttpError(400, "card_choice", "이 카드에서 고를 수 없는 것입니다.");
    const where = `${CARD_PLACE_LABEL[place]}에서`;
    const fact = (action: "handed" | "sent" | "declined" | "rewrite", words: string | null) => ({
      kind: "outward" as const, action, role: draft.madeBy.role, seq: draft.madeBy.seq, what: OUTWARD_KIND_LABEL[draft.kind], to: toLine(draft.to),
      subject: draft.subject, revision: draft.revision, line: words, reply: draft.reply, delivery: null,
    });
    const decided = (action: "handed" | "sent" | "declined" | "rewrite", request: string | null, words: string | null = null) =>
      this.options.runs.outwardDecided(draft.runId, draft.stepId, draft.id, draft.revision, { action, text: request, reply: draft.reply, awaited: awaitedReply(draft), fact: fact(action, words) }, place);
    switch (choiceId) {
      case "send": {
        // What is handed over is what the draft named: every copy must still be there, as hashed.
        if (this.files(draft).length !== draft.attachments.length) throw new HttpError(409, "outward_files", "첨부 파일의 사본을 찾지 못했습니다. 팀원에게 「고쳐서 다시」로 다시 올려 달라고 해 주세요.");
        await decided("handed", null);
        this.options.store.save({ ...draft, state: "handed", handed: { place, at: this.now() } });
        this.options.changed?.(draft);
        return `${where} 「내가 보낸다」: 보낼 준비를 넘겼습니다. Workbench는 보내지 않습니다. 보낸 뒤 「보냈음」을 누르면 일지에 「사람이 보냄」으로 적힙니다.`;
      }
      case "rewrite": {
        const words = line(text, 600, this.options.scrub);
        if (!words) throw new HttpError(400, "card_text", "팀원에게 보낼 한 줄을 적어 주세요.");
        await decided("rewrite", rewriteRequest(draft, words), words);
        this.close({ ...draft, state: "rewrite" });
        this.options.changed?.(draft);
        return `${where} 「고쳐서 다시」: 팀원에게 고쳐 달라고 했습니다. 새 판이 오면 다시 묻습니다.`;
      }
      case "decline":
        await decided("declined", declinedRequest(draft));
        this.close({ ...draft, state: "declined" });
        this.options.changed?.(draft);
        return `${where} 「보내지 않기」: 아무것도 보내지 않습니다. 팀원은 보내지 않은 채 이어 갑니다.`;
      case "sent":
        await decided("sent", draft.reply ? null : sentRequest(draft));
        this.close({ ...draft, state: "sent" });
        this.options.changed?.(draft);
        return `${where} 「보냈음」: 일지에 「사람이 보냄」으로 적었습니다.${draft.reply ? " 회신을 기다립니다(회신이 오면 「회신 옴」)." : " 팀원이 이어 갑니다."}`;
      default: // later
        this.options.store.save({ ...draft, later: (draft.later ?? 0) + 1 });
        this.options.changed?.(draft);
        return `${where} 「아직」: 아무것도 적지 않았습니다. 보낸 뒤 「보냈음」을 눌러 주세요.`;
    }
  }

  /** The hand-off of a draft revision the person chose to send (PC keys; read only). */
  handoff(draftId: string, revision: number): OutwardHandoff {
    const draft = this.options.store.get(draftId, revision);
    if (!draft || draft.state !== "handed") throw new HttpError(404, "outward_missing", "넘겨받은 초안이 없습니다. 카드에서 「내가 보낸다」를 먼저 골라 주세요.");
    return handoffOf(draft, this.files(draft), this.options.scrub);
  }
}

/** The copy's file name: the person's name for it, with the project file's extension, nothing that leaves its folder. */
function fileName(name: string, path: string): string {
  const ext = /\.[A-Za-z0-9]{1,10}$/.exec(path)?.[0] ?? "";
  const base = name.replace(/[\\/\0]/g, "_").replace(/^\.+/, "").replace(/\s+/g, " ").trim().slice(0, 100) || "첨부";
  return base.toLowerCase().endsWith(ext.toLowerCase()) ? base : `${base}${ext}`;
}

function hashOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
