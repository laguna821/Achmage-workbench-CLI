import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";
import { OUTSIDE_EFFECTS, OUTWARD_DRAFT_FIRST, type ApprovalGrant, type GrantDraft, type GrantHold, type GrantSubject, type GrantUsage, type OutsideEffect, type PermissionRequest, type PolicyDecision, type Provider, type RequestActor } from "@workbench/contracts";
import { HttpError } from "../errors.ts";
import { realTarget } from "../providers/gemini-map.ts";
import { readGrant } from "./draft.ts";
import { GrantStore } from "./grant-store.ts";
import { decide, denyResolve, effectOf, executionOf, plainResolve, type PolicyContext } from "./policy-decide.ts";
import { effectOfTool, inside, type FixedDeny } from "./policy-rules.ts";
import { parseCommandLine, plainLine, programChain } from "./policy-command.ts";
import { isCoveredFetchProgram, readFetch } from "./policy-net.ts";

// The approval broker (0.5.7 B2, plan § 3.6): the grants, which conversation works under which, and the one place the
// three adapters ask before they make an approval card. Authority is written by the gateway only: a grant is created
// by `createGrant` (provisioning, B3) or `readOnlyGrant` (an expert's look-around, C), widened by `widen` (the person's
// "범위에 추가" card, B6), bound to a conversation by `bindSession`, paused / resumed / revoked by the owner's routes.
// No engine tool and no HTTP body an engine could write reaches any of these (grant-http.ts has no create or widen
// route; the deny list keeps an engine under a grant away from the gateway's address, token and data folder).

/** What the broker reads of a conversation (sessions.ts `grantView`). */
export type GrantSessionView = { provider: Provider; workId: string; cwd: string; requestId: string | null; actor: RequestActor | null; sessionId?: string };

/** A conversation's notice line (one per turn and kind of refusal; later refusals of the turn update it). */
export type GrantNotice = { kind: "notice"; id: string; level: "info"; text: string; at: number };

export type GrantBrokerOptions = {
  store: GrantStore;
  view: (sessionId: string) => GrantSessionView | null;
  /** The deny list's places now (home, vault, experts' files, data folder, ports). */
  fixed: () => FixedDeny;
  /** The credential scrubber: nothing stored reaches the record or a line. */
  scrub: (text: string) => string;
  notice: (sessionId: string, item: GrantNotice) => void;
  /** A work id the gateway knows (createGrant refuses others). */
  workExists?: (workId: string) => boolean;
  /** Folders a conversation always reads (its attachments). */
  readable?: string[];
  /** The MCP servers the gateway itself hands a conversation's engine (their names): only those count as Workbench's. */
  gatewayServers?: (sessionId: string) => string[];
  /** The home folder (a grant's write list may not name it or what holds it); default the OS user's. */
  home?: string;
  /** Grants changed (screens listen). */
  changed?: (grant: ApprovalGrant) => void;
  now?: () => number;
  /**
   * 0.5.8 53b: the line a conversation under a grant gets when its engine tries an outside effect itself — the draft
   * that waits on the person's card, or "make a draft", or (no draft tool there) "this conversation does not send".
   * Absent: OUTWARD_DRAFT_FIRST.
   */
  outward?: (sessionId: string, request: PermissionRequest) => string;
  /**
   * 0.5.8 53b (review F2): whether a conversation is a project team member's (its session carries `teamMember`, set by
   * provisioning). Such a conversation gets the draft rule whatever its grant is — revoked, expired or none at all.
   */
  member?: (sessionId: string) => boolean;
  localMember?: (sessionId: string, teamId: string) => boolean;
};

/** The ready-made read-only grant: reads anywhere outside the deny list, reading the project's other conversations, safe fetches; nothing written, run or sent. */
export const READ_ONLY_DRAFT: GrantDraft = {
  files: { write: [], read: "anywhere" },
  commands: { allow: [] },
  network: { fetch: "read" },
  tools: ["workbench-peers"],
  effects: Object.fromEntries(OUTSIDE_EFFECTS.map((effect) => [effect, "deny"])) as Record<OutsideEffect, "deny" | "ask">,
  engines: ["claude", "codex", "gemini"],
  budget: { maxConcurrent: 1, maxRunsPerDay: 24, maxSteps: 50, expiresAt: null },
};
export const READ_ONLY_HASH = "read-only:v1";
/** The id decisions carry while a request runs under `readOnlyFor` (no stored grant has it). */
export const READ_ONLY_ID = "read-only";

/** A grant's draft part (what a revision stores). */
function draftOf(grant: ApprovalGrant): GrantDraft {
  return { files: { ...grant.files }, commands: { allow: [...grant.commands.allow] }, network: { fetch: Array.isArray(grant.network.fetch) ? [...grant.network.fetch] : grant.network.fetch }, tools: [...grant.tools], effects: { ...grant.effects }, engines: [...grant.engines], budget: { ...grant.budget } };
}

/** The draft with exactly what one held request needs added, or the line why it cannot be added. */
function widenFor(draft: GrantDraft, request: PermissionRequest, view: GrantSessionView): GrantDraft | string {
  const next: GrantDraft = { ...draft, files: { ...draft.files }, commands: { allow: [...draft.commands.allow] }, network: { fetch: Array.isArray(draft.network.fetch) ? [...draft.network.fetch] : draft.network.fetch }, tools: [...draft.tools] };
  const addHosts = (hosts: string[]): string | null => {
    if (!hosts.length) return null;
    if (next.network.fetch === "read") return "웹 읽기 전체가 허락된 범위에는 주소 하나를 더할 수 없습니다(이번만 허용을 쓰세요).";
    const list = next.network.fetch === "none" ? [] : (next.network.fetch as string[]);
    next.network = { fetch: [...new Set([...list, ...hosts])] };
    return null;
  };
  if (!view.provider || !next.engines.includes(view.provider)) return "허락 범위에 없는 AI 엔진입니다.";
  if (request.unresolved) return "풀리지 않는 링크를 거치는 경로입니다.";
  switch (request.kind) {
    case "edit": {
      // Exact entries (third review T4): that path only; a folder tree only when the held request explicitly asked for
      // a folder (Codex's permissions request).
      if (!request.targets.length) return "경로가 없습니다.";
      const form = request.tool === "item/permissions/requestApproval" ? "tree:" : "exact:";
      next.files.write = [...new Set([...(next.files.write === "project" ? ["."] : next.files.write), ...request.targets.map((target) => `${form}${target}`)])];
      return next;
    }
    case "read": {
      if (!request.targets.length) return "경로가 없습니다.";
      const folder = ["Glob", "Grep", "LS", "item/permissions/requestApproval", "acp:search"].includes(request.tool ?? "");
      next.files.readPaths = [...new Set([...(next.files.readPaths ?? []), ...request.targets.map((target) => `${folder ? "tree:" : "exact:"}${target}`)])];
      return next;
    }
    case "command": {
      const line = request.targets[0];
      if (!line || request.targets.length !== 1) return "명령이 없습니다.";
      if (!plainLine(line)) return "셸 문법이 든 명령은 허락 범위에 넣지 않습니다(이번만 허용을 쓰세요).";
      // An exact entry (third review T3): this line only, from this folder — never a prefix of longer lines.
      const project = realTarget(view.cwd, "/");
      const folder = request.cwd ?? project;
      if (!inside(project, folder)) return "프로젝트 밖 폴더에서 실행한 명령은 넣지 않습니다.";
      next.commands.allow = [...new Set([...next.commands.allow, `exact:[${relative(project, folder) || "."}] ${line.trim()}`])];
      const parsed = parseCommandLine(line);
      const hosts = parsed.ok ? parsed.commands.flatMap((command) => { const chain = programChain(command); return isCoveredFetchProgram(chain.programs.at(-1) ?? "") ? (readFetch(chain.words)?.urls ?? []).map((url) => { const host = url.host.includes(":") ? `[${url.host}]` : url.host; return url.standard ? host : `${host}:${url.port}`; }) : []; }) : [];
      // Under "read the web" the command's public addresses are already covered; a list needs them added.
      return next.network.fetch === "read" ? next : addHosts(hosts) ?? next;
    }
    case "fetch":
      if (!request.targets.length) return "주소가 없는 웹 검색은 주소로 넣을 수 없습니다.";
      return addHosts(request.targets) ?? next;
    case "mcp": {
      const [target] = request.targets;
      if (!target || request.targets.length !== 1) return "도구 이름이 없습니다.";
      if (effectOfTool(target)) return "바깥으로 보내는 일을 하는 도구라 넣지 않습니다.";
      next.tools = [...new Set([...next.tools, `mcp:${target}`])];
      return next;
    }
    default:
      return "무엇을 하는지 알 수 없는 요청이라 넣지 않습니다.";
  }
}

const isSubject = (value: unknown): value is GrantSubject => {
  if (!value || typeof value !== "object") return false;
  const subject = value as Record<string, unknown>;
  const id = (key: string) => typeof subject[key] === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(subject[key] as string);
  return (Object.keys(subject).length === 1 && id("teamId")) || (Object.keys(subject).length === 2 && id("expertId") && id("missionId"));
};

/** The same subject, work and approved revision always make the same grant id (provisioning may run a step again). */
export const grantIdOf = (subject: GrantSubject, workId: string, revisionHash: string) =>
  `grant-${createHash("sha256").update(JSON.stringify(["teamId" in subject ? { teamId: subject.teamId } : { expertId: subject.expertId, missionId: subject.missionId }, workId, revisionHash])).digest("hex").slice(0, 32)}`;

function fingerprint(request: PermissionRequest): string | null {
  if (request.kind === "other" && executionOf(request) === request) return null;
  return JSON.stringify([request.kind, request.tool, request.targets, request.cwd ?? null, request.effect ?? null]);
}

function allowanceKey(request: PermissionRequest, grantId: string, revision: number, actor: RequestActor | null): string | null {
  const target = fingerprint(request);
  if (!target) return null;
  const scope = actor?.kind === "team" ? [actor.runId, actor.stepId] : actor;
  return JSON.stringify([grantId, revision, scope, target]);
}

/** Open holds kept per conversation (the oldest are dropped past this; each keeps its own count). */
export const HOLDS_PER_SESSION = 20;
/** Requests kept in one hold (later ones are counted, not kept). */
export const REQUESTS_PER_HOLD = 50;
/** Decisions under a grant in one day without any `reportUsage` before the missing wiring is recorded (once a day). */
export const BUDGET_UNREPORTED_AFTER = 50;

export class GrantBroker {
  private readonly options: GrantBrokerOptions;
  private readonly holdListeners = new Set<(hold: GrantHold) => void>();
  /** Refusal lines already shown this turn (`sessionId\0requestId\0kind` → count). */
  private readonly lines = new Map<string, { count: number; first: string }>();
  /** 이번만 허용: exactly this request, once, in this conversation. */
  private readonly allowances = new Map<string, Set<string>>();
  /** Decisions per grant and day while its use was never reported (`grantId\0day` → count). */
  private readonly unreported = new Map<string, number>();

  constructor(options: GrantBrokerOptions) {
    // Every view carries the conversation it is of (the gateway's server list is per conversation).
    this.options = { ...options, view: (sessionId) => { const view = options.view(sessionId); return view ? { ...view, sessionId } : null; } };
  }

  private now() { return this.options.now?.() ?? Date.now(); }

  // ── grants (gateway callers only) ──

  /**
   * A grant from an approved proposal's `GrantDraft` (validated as in the proposal), for one subject (a team, or an
   * expert's mission) and ONE work, recorded with the approved revision's hash. Calling again with the same subject,
   * work and hash answers the same id (no second grant). Throws HttpError 400 with every problem named.
   */
  createGrant(draft: unknown, subject: GrantSubject, workId: string, revisionHash: string): string {
    if (!isSubject(subject)) throw new HttpError(400, "grant_subject", "허락 범위의 주인은 { teamId } 또는 { expertId, missionId }여야 합니다.");
    if (typeof workId !== "string" || !workId || (this.options.workExists && !this.options.workExists(workId))) throw new HttpError(404, "grant_work", "허락 범위를 묶을 프로젝트가 없습니다.");
    if (typeof revisionHash !== "string" || !/^[A-Za-z0-9:._-]{1,128}$/.test(revisionHash)) throw new HttpError(400, "grant_hash", "승인한 판의 해시가 필요합니다.");
    const id = grantIdOf(subject, workId, revisionHash);
    const existing = this.options.store.get(id);
    if (existing) return id;
    const read = this.read(draft);
    const grant = this.options.store.insert({ id, subject, workId, draft: read.grant, approvedRevisionHash: revisionHash, by: "gateway", at: this.now() });
    this.options.changed?.(grant);
    return id;
  }

  /** The ready-made read-only grant for a work and subject (the experts' look-around); the same call answers the same id. */
  readOnlyGrant(workId: string, subject: GrantSubject): string {
    return this.createGrant(READ_ONLY_DRAFT, subject, workId, READ_ONLY_HASH);
  }

  /** 범위에 추가: a new revision from the person's card (a gateway caller; never an engine). */
  widen(grantId: string, draft: unknown, approvedRevisionHash?: string | null): ApprovalGrant {
    const grant = this.require(grantId);
    if (grant.state === "revoked") throw new HttpError(409, "grant_revoked", "거둔 허락 범위는 넓힐 수 없습니다. 새로 승인해 주세요.");
    const read = this.read(draft);
    const next = this.options.store.revise(grantId, read.grant, approvedRevisionHash ?? grant.approvedRevisionHash, "person", this.now());
    this.options.changed?.(next);
    return next;
  }

  /**
   * A draft checked as a proposal's grant is, and its write list: each entry inside the project (relative, no `..`) or
   * an absolute folder that is neither `/`, the home folder, nor a folder holding the home folder.
   */
  private read(draft: unknown): { ok: true; grant: GrantDraft } {
    const read = readGrant(draft, this.options.scrub);
    if (!read.ok) throw new HttpError(400, "grant_invalid", `허락 범위가 올바르지 않습니다: ${read.errors.slice(0, 12).join(" / ")}`);
    const home = (this.options.home ?? homedir()).replace(/\/+$/, "");
    for (const [field, list] of [["write", Array.isArray(read.grant.files.write) ? read.grant.files.write : []], ["readPaths", read.grant.files.readPaths ?? []]] as const) {
      const bad = list.find((raw) => {
        const entry = raw.replace(/^(exact|tree):/, "");
        const path = entry.replace(/^~(?=\/|$)/, home).replace(/\/+$/, "") || "/";
        if (!isAbsolute(path)) return path.split(/[\\/]+/).includes("..") || path.startsWith("$");
        return path === "/" || path === home || home.startsWith(`${path}/`);
      });
      if (bad !== undefined) throw new HttpError(400, "grant_invalid", `허락 범위가 올바르지 않습니다: grant.files.${field}: 「${bad}」처럼 넓은 곳은 허락 범위에 둘 수 없습니다.`);
    }
    return read;
  }

  /**
   * Budget (plan § 3.6): the team unit (B5) reports a grant's use whenever it changes — a run starts or ends, a step is
   * done, the day turns — with ONE call. The broker then holds every request past `maxRunsPerDay`, `maxConcurrent` or
   * `maxSteps`. Expiry needs no report.
   */
  reportUsage(grantId: string, usage: GrantUsage) {
    this.require(grantId);
    const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0);
    this.options.store.setUsage(grantId, { runsToday: count(usage.runsToday), concurrent: count(usage.concurrent), steps: count(usage.steps) }, this.now());
  }

  /**
   * Whether ONE MORE run may start under the grant now (the team unit asks before it starts a step's run): null, or the
   * line why not (not in force, a day's runs, runs at once, steps used up).
   */
  budgetRefusal(grantId: string): string | null {
    const grant = this.get(grantId);
    if (!grant || grant.state !== "active") return "허락 범위가 지금 쓰이지 않는 상태입니다.";
    const used = this.options.store.usage(grantId) ?? { runsToday: 0, concurrent: 0, steps: 0 };
    if (used.runsToday + 1 > grant.budget.maxRunsPerDay) return `오늘 팀원에게 보낼 수 있는 요청 수(${grant.budget.maxRunsPerDay}번)를 다 썼습니다.`;
    if (used.concurrent + 1 > grant.budget.maxConcurrent) return `동시에 ${grant.budget.maxConcurrent}개까지만 실행합니다.`;
    if (used.steps >= grant.budget.maxSteps) return `단계 수(${grant.budget.maxSteps}개)를 다 썼습니다.`;
    return null;
  }

  get(grantId: string): ApprovalGrant | null {
    const grant = this.options.store.get(grantId);
    if (grant && grant.state === "active" && grant.budget.expiresAt !== null && grant.budget.expiresAt <= this.now()) {
      this.options.store.setState(grantId, "expired", this.now());
      return this.options.store.get(grantId);
    }
    return grant;
  }

  private require(grantId: string): ApprovalGrant {
    const grant = this.get(grantId);
    if (!grant) throw new HttpError(404, "grant_missing", "그 허락 범위가 없습니다.");
    return grant;
  }

  list(workId?: string | null): ApprovalGrant[] { return this.options.store.list(workId).map((grant) => this.get(grant.id)!); }
  revisions(grantId: string) { this.require(grantId); return this.options.store.revisions(grantId); }

  private setState(grantId: string, state: ApprovalGrant["state"], from: ApprovalGrant["state"][], refusal: string): ApprovalGrant {
    const grant = this.require(grantId);
    if (grant.state === state) return grant;
    if (!from.includes(grant.state)) throw new HttpError(409, "grant_state", refusal);
    this.options.store.setState(grantId, state, this.now());
    const next = this.require(grantId);
    this.options.changed?.(next);
    return next;
  }

  pause(grantId: string) { return this.setState(grantId, "paused", ["active"], "지금 쓰이는 허락 범위만 멈출 수 있습니다."); }
  resume(grantId: string) { return this.setState(grantId, "active", ["paused"], "멈춘 허락 범위만 다시 쓸 수 있습니다."); }
  /** Final: the conversations under it behave as ordinary conversations again (cards for the person). */
  revoke(grantId: string) { return this.setState(grantId, "revoked", ["active", "paused", "expired", "exhausted"], "이미 거둔 허락 범위입니다."); }
  /** The team unit used up the steps (`budget.maxSteps`). */
  exhaust(grantId: string) { return this.setState(grantId, "exhausted", ["active", "paused"], "지금 쓰이는 허락 범위만 다 쓴 것으로 표시할 수 있습니다."); }

  // ── conversations ──

  /** This conversation works under the grant (one work: the conversation must be in the grant's work). */
  bindSession(sessionId: string, grantId: string) {
    const grant = this.require(grantId);
    if (grant.state === "revoked") throw new HttpError(409, "grant_revoked", "거둔 허락 범위에는 대화를 묶을 수 없습니다.");
    const view = this.options.view(sessionId);
    if (!view) throw new HttpError(404, "session_missing", "그 대화가 없습니다.");
    if (view.workId !== grant.workId) throw new HttpError(409, "grant_work", "허락 범위는 그 프로젝트의 대화에만 묶습니다.");
    this.options.store.bind(sessionId, grantId, this.now());
  }

  unbindSession(sessionId: string) { this.options.store.unbind(sessionId); }

  /** The grant a conversation works under (null: none, or revoked). */
  grantOf(sessionId: string): ApprovalGrant | null {
    const id = this.options.store.grantOfSession(sessionId);
    const grant = id ? this.get(id) : null;
    return grant && grant.state !== "revoked" ? grant : null;
  }

  /** Under a grant: the engine runs so that every action is asked, never with 전체 접근. */
  governed(sessionId: string): boolean { return this.grantOf(sessionId) !== null || this.readOnlyNow(sessionId, this.options.view(sessionId)?.requestId ?? null); }

  /** Nobody watches this request (the caller says so before it sends; kept across a restart). */
  markUnattended(requestId: string) { this.options.store.markUnattended(requestId, this.now()); }

  /** The broker has anything to say about this conversation's running turn (else the adapter does exactly what 0.5.6 did). */
  concerns(sessionId: string): boolean {
    if (this.governed(sessionId)) return true;
    const requestId = this.options.view(sessionId)?.requestId;
    return Boolean(requestId && this.options.store.unattended(requestId));
  }

  /** 이번만 허용 (the person's card): exactly this request is allowed once in this conversation. */
  allowOnce(sessionId: string, request: PermissionRequest, hold?: GrantHold) {
    const view = this.options.view(sessionId);
    const grant = hold ? this.options.store.get(hold.grantId) : this.effectiveGrant(sessionId, view?.requestId ?? null);
    if (!grant || (hold && grant.revision !== hold.grantRevision)) throw new HttpError(409, "grant_changed", "허락 범위가 바뀌었습니다. 현재 권한으로 요청을 다시 확인해 주세요.");
    const set = this.allowances.get(sessionId) ?? new Set<string>();
    const key = allowanceKey(request, grant.id, grant.revision, hold ? hold.actor : view?.actor ?? null);
    if (key === null) return;
    set.add(key);
    this.allowances.set(sessionId, set);
  }

  // ── holds ──

  /** The caller (the team unit) is told once per turn when something was held; later holds of the turn join it. */
  onHold(listener: (hold: GrantHold) => void): () => void {
    this.holdListeners.add(listener);
    return () => this.holdListeners.delete(listener);
  }

  /** The open holds of a conversation (one per turn, newest last, at most HOLDS_PER_SESSION), kept across a restart. */
  held(sessionId: string): GrantHold[] { return this.options.store.holds(sessionId); }

  /** The card was answered (or the step moved on): the hold is closed. */
  clearHold(sessionId: string, requestId: string | null) {
    this.options.store.deleteHold(sessionId, requestId);
    for (const key of [...this.lines.keys()]) if (key.startsWith(`${sessionId}\0${requestId ?? ""}\0`)) this.lines.delete(key);
  }

  // ── the decision ──

  /** The decision for one request of a conversation's running turn: decided, recorded, the conversation told, holds folded. */
  decideFor(sessionId: string, request: PermissionRequest): PolicyDecision {
    const view = this.options.view(sessionId);
    if (!view) return { decision: "ask" };
    const grant = this.effectiveGrant(sessionId, view.requestId);
    const unattended = Boolean(view.requestId && this.options.store.unattended(view.requestId));
    if (!grant && !unattended) return { decision: "ask" };
    const allowances = this.allowances.get(sessionId);
    const key = grant && allowanceKey(request, grant.id, grant.revision, view.actor);
    const context: PolicyContext = { ...this.contextFor(view, grant, unattended), once: () => key !== null && Boolean(allowances?.has(key)) };
    if (grant && grant.id !== READ_ONLY_ID) this.noteUnreported(sessionId, view, grant);
    const decision = decide(context, view.actor, request);
    if (decision.decision === "allow" && decision.rule === "once" && key !== null) allowances?.delete(key);
    if (decision.decision === "ask") return decision;
    const scrubbed = this.scrubRequest(request);
    this.options.store.audit({ at: this.now(), sessionId, requestId: view.requestId, actor: view.actor, request: scrubbed, decision });
    if (decision.decision === "deny" || decision.decision === "hold") this.say(sessionId, view.requestId, decision.decision, this.options.scrub(decision.message));
    if (decision.decision === "hold") this.hold(sessionId, view, grant!, scrubbed);
    return decision;
  }

  /** Whether the team unit has ever reported this grant's use (budgets are enforced only after `reportUsage`). */
  usageReported(grantId: string): boolean { return this.options.store.usage(grantId) !== null; }

  /**
   * A grant used more than BUDGET_UNREPORTED_AFTER times in a day whose use was never reported: one record row
   * `budget_unreported` that day (the budget is not being enforced — the wiring is missing). Never blocks.
   */
  private noteUnreported(sessionId: string, view: GrantSessionView, grant: ApprovalGrant) {
    if (this.options.store.usage(grant.id)) return;
    const key = `${grant.id}\0${new Date(this.now()).toISOString().slice(0, 10)}`;
    const count = (this.unreported.get(key) ?? 0) + 1;
    this.unreported.set(key, count);
    if (this.unreported.size > 500) this.unreported.delete(this.unreported.keys().next().value!);
    if (count !== BUDGET_UNREPORTED_AFTER + 1) return;
    this.options.store.audit({
      at: this.now(), sessionId, requestId: view.requestId, actor: view.actor,
      request: { kind: "other", targets: [], title: "예산 사용량이 보고되지 않음", detail: `허락 범위 ${grant.id}: 오늘 ${count}번 판단했지만 사용량 보고(reportUsage)가 한 번도 없어 실행 횟수·동시 실행·단계 수를 지키지 못합니다.`, tool: "budget_unreported" },
      decision: { decision: "ask" }, rule: "budget_unreported", grantId: grant.id,
    });
  }

  private localMember(view: GrantSessionView, grant: ApprovalGrant | null): boolean {
    return Boolean(view.sessionId && (view.actor?.kind === "team" || view.actor?.kind === "person") && grant && grant.state === "active"
      && grant.id !== READ_ONLY_ID && "teamId" in grant.subject
      && (grant.budget.expiresAt === null || grant.budget.expiresAt > this.now())
      && this.options.localMember?.(view.sessionId, grant.subject.teamId));
  }

  /** What `decide` is handed for a conversation's view and grant (the one-time allowances are added by the caller). */
  private contextFor(view: GrantSessionView, grant: ApprovalGrant | null, unattended: boolean): PolicyContext {
    return {
      grant, provider: view.provider, project: realTarget(view.cwd, "/"), unattended, now: this.now(), fixed: this.options.fixed(),
      resolve: plainResolve, denyResolve, readable: this.options.readable ?? [],
      localTeam: this.localMember(view, grant),
      gatewayServers: view.sessionId ? this.options.gatewayServers?.(view.sessionId) ?? [] : [],
      usage: grant && grant.id !== READ_ONLY_ID ? this.options.store.usage(grant.id) : null,
    };
  }

  // ── the workflow's "원본 확인 턴": one request under the read-only rules ──

  /**
   * For ONE request of a conversation, decide by the ready-made read-only rules (READ_ONLY_DRAFT) INSTEAD of its grant:
   * reads and safe fetches only; every edit, command and outside effect held. Kept across a restart; it applies only
   * while that request's turn runs.
   */
  readOnlyFor(sessionId: string, requestId: string): void {
    if (typeof requestId !== "string" || !requestId) throw new HttpError(400, "request_required", "요청 id가 필요합니다.");
    this.options.store.setReadOnly(sessionId, requestId, this.now());
  }

  /**
   * The read-only rules apply to this conversation's running request. The mark names one request id, so it stops
   * applying when that request's turn ends (the next request has another id); the row stays until the next mark replaces
   * it — it is never cleared on a mismatch, because the caller marks a request before it starts, while the previous turn
   * may still be deciding.
   */
  private readOnlyNow(sessionId: string, requestId: string | null): boolean {
    const marked = this.options.store.readOnly(sessionId);
    return Boolean(marked && requestId === marked);
  }

  /** The grant a decision uses now: the read-only one during a marked request, else the conversation's own. */
  private effectiveGrant(sessionId: string, requestId: string | null): ApprovalGrant | null {
    if (this.readOnlyNow(sessionId, requestId)) {
      const own = this.grantOf(sessionId);
      return { ...READ_ONLY_DRAFT, id: READ_ONLY_ID, revision: 1, state: "active", subject: own?.subject ?? { teamId: "read-only" }, workId: own?.workId ?? this.options.view(sessionId)?.workId ?? "", approvedRevisionHash: READ_ONLY_HASH, createdAt: 0, updatedAt: 0 };
    }
    return this.grantOf(sessionId);
  }

  // ── the person's answer to a folded hold (이번만 허용 / 범위에 추가 / 거절) ──

  /**
   * The person's answer to ONE hold (that conversation and turn). "once": each held request is allowed once (bound to
   * the conversation, kind, targets and folder). "add": the grant is widened, as a new revision, by exactly what each held
   * request needs — an exact path (never its folder) into `files.write` / `files.readPaths`, the exact plain command
   * line into `commands.allow` (plus its fetch hosts when the network rule needs them), `host` / `host:port` into
   * `network.fetch`, `mcp:<server>/<tool>` into `tools` — and each addition is kept only if the request is then allowed
   * by the rules (so nothing on the deny list, no outside effect, nothing not plain, no `other`, no limit overflow can
   * be added: those are returned in `notAdded` with why). A failed local addition leaves the hold available for a retry.
   * A stored outside effect cannot be approved here. Requests past the 50 kept in a hold are counted only.
   */
  answerHold(sessionId: string, requestId: string | null, choice: "once" | "add" | "deny"): { grant: ApprovalGrant | null; requests: PermissionRequest[]; added: PermissionRequest[]; notAdded: { request: PermissionRequest; why: string }[] } {
    if (choice !== "once" && choice !== "add" && choice !== "deny") throw new HttpError(400, "hold_choice", "이번만 허용 / 범위에 추가 / 거절 중 하나여야 합니다.");
    const hold = this.options.store.hold(sessionId, requestId);
    if (!hold) throw new HttpError(404, "hold_missing", "그 대기 요청이 없습니다.");
    const requests = hold.requests;
    // An old hold can still contain an action that now goes through the external draft workflow.
    // Discard the whole approval so none of its requests acquires a local grant or a one-time allowance.
    if (choice !== "deny" && requests.some((request) => request.effect ?? effectOf(executionOf(request)))) {
      this.clearHold(sessionId, requestId);
      throw new HttpError(409, "hold_outward", OUTWARD_DRAFT_FIRST);
    }
    const added: PermissionRequest[] = [];
    const notAdded: { request: PermissionRequest; why: string }[] = [];
    let grant = this.options.store.get(hold.grantId);
    if (choice === "once") {
      if (requests.some((request) => fingerprint(request) === null)) throw new HttpError(409, "hold_not_identified", "실행 대상을 식별할 수 없는 요청입니다. 기존 요청을 거절하거나 팀 접근 방식을 정한 뒤 다시 시도해 주세요.");
      for (const request of requests) this.allowOnce(sessionId, request, hold);
    }
    if (choice === "add") {
      const view = this.options.view(sessionId);
      if (!grant || grant.state === "revoked" || !view) for (const request of requests) notAdded.push({ request, why: "넓힐 허락 범위가 없습니다(거둔 범위이거나 원본 확인 턴)." });
      else {
        const plan = this.additions(grant, view, requests, hold.actor);
        added.push(...plan.added);
        notAdded.push(...plan.notAdded);
        if (notAdded.length) added.length = 0;
        else if (added.length) grant = this.widen(grant.id, plan.draft);
      }
    }
    if (choice !== "add" || added.length) this.clearHold(sessionId, requestId);
    this.options.store.audit({
      at: this.now(), sessionId, requestId, actor: { kind: "person" },
      request: { kind: "other", targets: [], title: `대기 요청에 대한 사람의 답: ${choice === "once" ? "이번만 허용" : choice === "add" ? "범위에 추가" : "거절"}`, detail: `${requests.length}건${choice === "add" ? ` · 추가 ${added.length}건 · 추가 못 함 ${notAdded.length}건` : ""}`, tool: `hold:${choice}` },
      decision: { decision: "ask" }, rule: `person:${choice}`, grantId: hold.grantId,
    });
    return { grant, requests, added, notAdded };
  }

  /**
   * What 「범위에 추가」 adds for these requests to this grant (the same rule the hold card uses): the widened draft, and per
   * request whether it went in or why not. Nothing is written here.
   */
  private additions(grant: ApprovalGrant, view: GrantSessionView, requests: PermissionRequest[], actor: RequestActor | null): { draft: GrantDraft; added: PermissionRequest[]; notAdded: { request: PermissionRequest; why: string }[] } {
    let draft = draftOf(grant);
    const added: PermissionRequest[] = [];
    const notAdded: { request: PermissionRequest; why: string }[] = [];
    for (const request of requests) {
      const candidate = widenFor(draft, request, view);
      if (typeof candidate === "string") { notAdded.push({ request, why: candidate }); continue; }
      try { this.read(candidate); } catch (error) { notAdded.push({ request, why: error instanceof Error ? error.message : String(error) }); continue; }
      const probe: ApprovalGrant = { ...grant, ...candidate };
      const decision = decide(this.contextFor({ ...view, requestId: null }, probe, false), actor ?? { kind: "team", runId: "", stepId: "" }, request);
      if (decision.decision !== "allow") { notAdded.push({ request, why: decision.decision === "deny" ? decision.message : decision.decision === "hold" ? decision.message : "사람이 확인해야 하는 일(바깥으로 보내는 일)이라 넣지 않습니다." }); continue; }
      draft = candidate;
      added.push(request);
    }
    return { draft, added, notAdded };
  }

  /**
   * 0.5.8 Z2 (the record suggests, the person widens): whether ONE request of a conversation under `grantId` could go into
   * the grant by the 「범위에 추가」 rule, and whether the grant already allows it. Nothing is written.
   */
  additionFor(grantId: string, sessionId: string, request: PermissionRequest): { ok: true } | { ok: false; why: string; covered?: boolean } {
    const grant = this.get(grantId);
    const view = this.options.view(sessionId);
    if (!grant || grant.state === "revoked" || !view) return { ok: false, why: "넓힐 허락 범위나 그 대화가 없습니다." };
    const now = decide(this.contextFor({ ...view, requestId: null }, grant, false), { kind: "team", runId: "", stepId: "" }, request);
    if (now.decision === "allow") return { ok: false, why: "이미 허락 범위 안입니다.", covered: true };
    const plan = this.additions(grant, view, [request], null);
    return plan.added.length ? { ok: true } : { ok: false, why: plan.notAdded[0]?.why ?? "넣을 수 없습니다." };
  }

  /**
   * 0.5.8 Z2: the person pressed 「범위에 넣기」 on a suggestion — a new grant revision exactly as 「범위에 추가」 makes it
   * (same rule, same checks), and one record row of the person's choice and place.
   */
  addFromRecord(grantId: string, sessionId: string, request: PermissionRequest, place: string): { grant: ApprovalGrant; added: boolean; why: string | null } {
    const grant = this.require(grantId);
    const view = this.options.view(sessionId);
    if (grant.state === "revoked" || !view) throw new HttpError(409, "grant_revoked", "넓힐 허락 범위나 그 대화가 없습니다.");
    const plan = this.additions(grant, view, [request], null);
    const next = plan.added.length ? this.widen(grant.id, plan.draft) : grant;
    this.options.store.audit({
      at: this.now(), sessionId, requestId: null, actor: { kind: "person" },
      request: { kind: "other", targets: [], title: "기록을 보고 범위에 넣음(사람)", detail: `${place} · ${plan.added.length ? "넣음" : `넣지 못함: ${plan.notAdded[0]?.why ?? ""}`}`, tool: "suggest:add" },
      decision: { decision: "ask" }, rule: "person:suggest-add", grantId,
    });
    return { grant: next, added: plan.added.length > 0, why: plan.added.length ? null : plan.notAdded[0]?.why ?? null };
  }

  /** 0.5.8 Z2: 「거두기」 on a suggestion — a new revision without that one line (nothing else changes). */
  withdrawLine(grantId: string, field: "commands" | "tools" | "write" | "readPaths" | "hosts", entry: string, place: string): ApprovalGrant {
    const grant = this.require(grantId);
    const draft = draftOf(grant);
    const drop = (list: string[]) => list.filter((value) => value !== entry);
    if (field === "commands") draft.commands.allow = drop(draft.commands.allow);
    else if (field === "tools") draft.tools = drop(draft.tools);
    else if (field === "write") draft.files.write = Array.isArray(draft.files.write) ? drop(draft.files.write) : draft.files.write;
    else if (field === "readPaths") draft.files.readPaths = drop(draft.files.readPaths ?? []);
    else draft.network = { fetch: Array.isArray(draft.network.fetch) ? drop(draft.network.fetch) : draft.network.fetch };
    const next = this.widen(grantId, draft);
    this.options.store.audit({
      at: this.now(), sessionId: "-", requestId: null, actor: { kind: "person" },
      request: { kind: "other", targets: [], title: "쓰지 않는 허락 한 줄을 거둠(사람)", detail: `${place} · ${field}: ${this.options.scrub(entry)}`, tool: "suggest:withdraw" },
      decision: { decision: "ask" }, rule: "person:suggest-withdraw", grantId,
    });
    return next;
  }

  /** A grant's every revision (the suggestions read when a line first appeared). */
  revisionRows(grantId: string) { return this.options.store.revisions(grantId); }

  /** The record of one grant, newest first, as far back as `since` (bounded). */
  auditSince(grantId: string, since: number, cap = 5_000) {
    const rows: ReturnType<GrantStore["auditRows"]> = [];
    let before: number | null = null;
    while (rows.length < cap) {
      const page = this.options.store.auditRows({ grantId, limit: 500, before });
      if (!page.length) break;
      rows.push(...page);
      before = page.at(-1)!.id;
      if (page.at(-1)!.at < since || page.length < 500) break;
    }
    return rows.filter((row) => row.at >= since);
  }

  private scrubRequest(request: PermissionRequest): PermissionRequest {
    const scrub = this.options.scrub;
    return { ...request, targets: request.targets.map(scrub), title: scrub(request.title), detail: request.detail === null ? null : scrub(request.detail), ...(request.cwd ? { cwd: scrub(request.cwd) } : {}) };
  }

  /** One line per turn and kind; later refusals of the same turn update its count. */
  private say(sessionId: string, requestId: string | null, kind: "deny" | "hold", text: string) {
    const key = `${sessionId}\0${requestId ?? ""}\0${kind}`;
    const seen = this.lines.get(key);
    const entry = seen ? { count: seen.count + 1, first: seen.first } : { count: 1, first: text };
    this.lines.set(key, entry);
    if (this.lines.size > 2000) this.lines.delete(this.lines.keys().next().value!);
    const line = entry.count > 1 ? `${entry.first} (이번 차례에 ${entry.count}건)` : entry.first;
    this.options.notice(sessionId, { kind: "notice", id: `grant-${kind}:${requestId ?? sessionId}`, level: "info", text: line, at: this.now() });
  }

  private hold(sessionId: string, view: GrantSessionView, grant: ApprovalGrant, request: PermissionRequest) {
    const open = this.options.store.hold(sessionId, view.requestId);
    if (open) {
      if (open.requests.length < REQUESTS_PER_HOLD) open.requests.push(request);
      open.count = (open.count ?? open.requests.length - 1) + 1;
      this.options.store.saveHold(open);
      return;
    }
    const hold: GrantHold = { sessionId, requestId: view.requestId, grantId: grant.id, grantRevision: grant.revision, actor: view.actor, requests: [request], at: this.now(), count: 1 };
    this.options.store.saveHold(hold);
    this.options.store.trimHolds(sessionId, HOLDS_PER_SESSION);
    for (const listener of this.holdListeners) {
      try { listener(hold); } catch { /* a listener's failure does not change the decision */ }
    }
  }

  /** The record (newest first) for the activity screen. */
  audit(filter: { sessionId?: string | null; grantId?: string | null; limit?: number; before?: number | null } = {}) {
    return this.options.store.auditRows(filter);
  }

  // ── 0.5.8 53b: what an engine under a grant may never do itself ──

  /**
   * An outside effect the rules recognise (send_message, send_email, publish, delete_outside, purchase), asked by an
   * engine of a conversation under a grant (or under the read-only rules of a 원본 확인 턴): never run, whatever the
   * grant's word for it is — "ask" too, and whoever runs the turn (a member, an unattended run, the person typing in a
   * member's conversation). 0.5.7 answered "ask" here, which put the engine's own 허용 card in front of the person (PC or
   * messenger) and ran the effect on 허용; 0.5.8 refuses it with ONE line that points to the draft waiting on the
   * person's card, or asks the member for one (`workbench-team draft`). What goes outside is sent by the person, from
   * their own mail program or messenger (bots/outward-service.ts). The fixed deny list keeps its own rule and line.
   * Null: not an outside effect, or no grant concerns the conversation (0.5.6 / the unattended rule decide as before).
   * `decide` (policy-decide.ts) and `decideFor` are unchanged (the 0.5.7 suites pin them); the adapters call `hook.decide`.
   */
  private outwardFor(sessionId: string, request: PermissionRequest): PolicyDecision | null {
    const view = this.options.view(sessionId);
    if (!view) return null;
    // Review F2: the rule does not need a LIVE grant. A member's conversation, or one ever bound to a grant (the binding
    // row stays when the grant is revoked), is under the draft rule; its effect is judged against the deny-all rules when
    // no grant of its own is in force (the fixed deny list still first).
    const grant = this.effectiveGrant(sessionId, view.requestId) ?? (this.drafting(sessionId) ? this.denyAllFor(view) : null);
    if (!grant) return null;
    const effect = request.effect ?? effectOf(executionOf(request));
    if (!effect) return null;
    const unattended = Boolean(view.requestId && this.options.store.unattended(view.requestId));
    // The fixed deny list first, as everywhere (its rule and line stay).
    const plain = decide(this.contextFor(view, grant, unattended), view.actor, request);
    if (plain.decision === "deny" && !plain.rule.startsWith("effect:")) return this.recorded(sessionId, view, request, plain);
    let line = OUTWARD_DRAFT_FIRST;
    try { line = this.options.outward?.(sessionId, request) ?? OUTWARD_DRAFT_FIRST; } catch { /* the default line */ }
    return this.recorded(sessionId, view, request, { decision: "deny", rule: `effect:${effect}:draft`, message: line });
  }

  /**
   * 53b (review F2) — THE rule that separates a member's conversation from the person's own: a conversation is under the
   * draft rule when its session carries `teamMember` (provisioning marks every member conversation; it stays after the
   * team is disbanded) OR the broker has a binding row for it (`grant_sessions`; a revoked grant keeps its rows). A
   * conversation with neither — the person's own, never part of a team, never bound — keeps the 0.5.6 behaviour.
   */
  drafting(sessionId: string): boolean {
    return Boolean(this.options.member?.(sessionId)) || this.options.store.grantOfSession(sessionId) !== null;
  }

  /** The deny-all rules (READ_ONLY_DRAFT's effects: every one "deny") for a member conversation with no grant in force. */
  private denyAllFor(view: GrantSessionView): ApprovalGrant {
    return { ...READ_ONLY_DRAFT, id: "draft-rule", revision: 1, state: "active", subject: { teamId: "draft-rule" }, workId: view.workId, approvedRevisionHash: "draft-rule:v1", createdAt: 0, updatedAt: 0 };
  }

  /** A refusal recorded and said, as `decideFor` records and says its own. */
  private recorded(sessionId: string, view: GrantSessionView, request: PermissionRequest, decision: PolicyDecision): PolicyDecision {
    this.options.store.audit({ at: this.now(), sessionId, requestId: view.requestId, actor: view.actor, request: this.scrubRequest(request), decision });
    if (decision.decision === "deny" || decision.decision === "hold") this.say(sessionId, view.requestId, decision.decision, this.options.scrub(decision.message));
    return decision;
  }

  /** What the adapters are handed (providers/types.ts `PolicyHook`). 0.5.8 53b: outside effects first (`outwardFor`). */
  readonly hook = {
    localTools: (sessionId: string) => {
      const view = this.options.view(sessionId);
      return Boolean(view && this.localMember(view, this.effectiveGrant(sessionId, view.requestId)));
    },
    // 53b (review F2): a conversation ever bound to a grant stays strict after a revoke (its engine asks the broker about
    // every action); a member's conversation of a team made without a grant asks the broker too (`concerns`), so an
    // effect is refused there while everything else is asked as in 0.5.6.
    governed: (sessionId: string) => this.governed(sessionId) || this.options.store.grantOfSession(sessionId) !== null,
    concerns: (sessionId: string) => this.concerns(sessionId) || this.drafting(sessionId),
    decide: (sessionId: string, request: PermissionRequest): PolicyDecision => this.outwardFor(sessionId, request) ?? this.decideFor(sessionId, request),
  };
}
