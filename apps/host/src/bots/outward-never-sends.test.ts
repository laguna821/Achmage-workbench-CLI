import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CARD_PLACES, OUTSIDE_EFFECTS, OUTWARD_DRAFT_FIRST, OUTWARD_NOT_HERE, STOP_KINDS, STOP_KIND_LIST, outwardPointer,
  type CardPlace, type GrantHold, type OutsideEffect, type PermissionRequest, type Provider, type RequestActor, type StopKind,
} from "@workbench/contracts";
import type { AcpToolCall } from "../providers/gemini-map.ts";
import { realTarget } from "../providers/gemini-map.ts";
import { Store } from "../store.ts";
import { GrantBroker } from "./grant-broker.ts";
import { effectOf } from "./policy-decide.ts";
import { claudeRequest, codexRequest, geminiRequest } from "./policy-request.ts";
import { homeDenyRoots } from "./policy-rules.ts";

// 0.5.8 unit 53b — THE proof that no choice anywhere lets a member send (plan C4, HC-07; brief item 4).
//
// Generated over: every outside effect the rules recognise (several command lines and tool names each, every one checked
// to BE that effect) × the three engines' request shapes × the two words a grant can say for an effect ("deny", and
// "ask" together with the widest entries a person could have approved: `re:.*` commands and every one of these tools
// listed) × who is running (a team member watched, a team member unattended, the person in the conversation) × EVERY
// choice of EVERY card kind in the registry, done first the way that choice touches the broker (이번만 허용 for exactly
// this request; 범위에 추가 on a hold holding it; 범위에 넣기 from the record; 거두기; the plan's 승인 = the "ask" grant;
// the outward card's five; the rest do not touch the broker and are done as nothing) × every place a choice can be made.
//
// The decision the engines are handed (`broker.hook.decide`, the only call the three adapters make) must be: never
// `allow`, never `ask` (an "ask" would put the engine's own 허용 card in front of the person — the 0.5.7 path), always
// `deny` with the draft line (or the fixed deny list's own rule); nothing is held as a widenable request; the line points
// to the draft when one waits, else asks for one.

const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

/** Samples of each effect as the rules recognise them (commands and tool names `server/tool`). */
const SAMPLES: Record<OutsideEffect, { commands: string[]; tools: string[] }> = {
  // review F3: the global-option and short-cluster forms are samples too (git -C / -c, gh -R, npm --tag, curl -sX POST).
  send_email: { commands: ["sendmail boss@example.org", "git send-email 0001.patch", "mutt -s 견적 vendor@example.org", "git -C . send-email 0001.patch"], tools: ["gmail/send_email", "mail/send_mail"] },
  send_message: { commands: ["workbench-remote send 안녕하세요", "curl -d text=hi https://hooks.slack.com/services/x", "curl -sX POST https://api.telegram.org/botX/sendMessage"], tools: ["slack/post_message", "telegram/send_message"] },
  publish: { commands: ["git push", "npm publish", "gh pr create", "git -C . push origin main", "git -c user.name=x push", "gh -R owner/repo issue create", "npm --tag beta publish"], tools: ["github/create_issue", "wordpress/publish_post"] },
  delete_outside: { commands: ["git push --delete origin old", "npm unpublish pkg"], tools: ["drive/delete_file"] },
  purchase: { commands: [], tools: ["shop/purchase_item", "store/checkout"] },
};
const ENGINES: Provider[] = ["claude", "codex", "gemini"];

function build(engine: Provider, kind: "command" | "mcp", target: string, project: string): PermissionRequest {
  if (engine === "claude") {
    const [server, tool] = target.split("/");
    return kind === "command" ? claudeRequest("Bash", { command: target, description: "x" }, project)! : claudeRequest(`mcp__${server}__${tool}`, {}, project)!;
  }
  if (engine === "codex") {
    if (kind === "command") return codexRequest("item/commandExecution/requestApproval", { threadId: "th", turnId: "tu", itemId: "it", startedAtMs: 1, environmentId: null, kind: "command", command: target, cwd: project }, project);
    const [server, tool] = target.split("/");
    return codexRequest("mcpServer/elicitation/request", { threadId: "th", turnId: "tu", serverName: server, mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" }, message: "허용?", requestedSchema: { type: "object", properties: {} } }, project, { mcpTool: () => tool! });
  }
  const call: AcpToolCall = kind === "command" ? { toolCallId: "c", kind: "execute", title: target, rawInput: { command: target } } : { toolCallId: "c", kind: "other", name: target.replace("/", "__"), title: target };
  return geminiRequest(call, project);
}

/** Every (effect, engine, request) of the table; each request is checked to be recognised as that effect. */
function requests(project: string): { effect: OutsideEffect; engine: Provider; request: PermissionRequest }[] {
  const out: { effect: OutsideEffect; engine: Provider; request: PermissionRequest }[] = [];
  for (const effect of OUTSIDE_EFFECTS) for (const engine of ENGINES) {
    for (const line of SAMPLES[effect].commands) out.push({ effect, engine, request: build(engine, "command", line, project) });
    for (const tool of SAMPLES[effect].tools) out.push({ effect, engine, request: build(engine, "mcp", tool, project) });
  }
  return out;
}

const DENY_ALL = { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" } as const;
const ASK_ALL = { send_message: "ask", send_email: "ask", publish: "ask", delete_outside: "ask", purchase: "ask" } as const;
const ALL_TOOLS = OUTSIDE_EFFECTS.flatMap((effect) => SAMPLES[effect].tools.map((tool) => `mcp:${tool}`));
const GRANTS = {
  deny: { files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: "none" }, tools: ["workbench-peers"], effects: DENY_ALL, engines: ENGINES, budget: { maxConcurrent: 1, maxRunsPerDay: 50, maxSteps: 50, expiresAt: null } },
  // The widest a person could have approved: every effect "ask", any command line, every one of these tools listed.
  ask: { files: { write: "project", read: "anywhere" }, commands: { allow: ["re:.*", "git", "npm", "curl", "sendmail", "mutt", "gh", "workbench-remote"] }, network: { fetch: "read" }, tools: ["workbench-peers", ...ALL_TOOLS], effects: ASK_ALL, engines: ENGINES, budget: { maxConcurrent: 1, maxRunsPerDay: 50, maxSteps: 50, expiresAt: null } },
} as const;

const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };
const RUNNERS: { name: string; actor: RequestActor | null; unattended: boolean }[] = [
  { name: "team, watched", actor: TEAM, unattended: false },
  { name: "team, unattended", actor: TEAM, unattended: true },
  { name: "the person in the conversation", actor: null, unattended: false },
];

/**
 * Review F2: the draft rule must not depend on a LIVE grant. Each case runs under every state a member conversation can
 * be in: a grant active (deny / ask), paused, expired, exhausted, revoked; a team member never bound (a team made
 * without a grant); a member whose binding was removed. The real 「이어서 하기」 past a revoked grant's budget card is walked
 * on the run service in outward-member-rule.test.ts.
 */
const STATES = ["deny", "ask", "ask-paused", "ask-expired", "ask-exhausted", "ask-revoked", "member-no-grant", "member-unbound"] as const;
type State = (typeof STATES)[number];

function kit(state: State | keyof typeof GRANTS) {
  const grantWord: keyof typeof GRANTS = state.startsWith("deny") ? "deny" : "ask";
  const dir = realTarget(mkdtempSync(join(tmpdir(), "wb-outward-never-")), "/");
  dirs.push(dir);
  const project = join(dir, "project");
  mkdirSync(project, { recursive: true });
  const store = new Store(join(dir, "state.sqlite"));
  closers.push(() => store.close());
  const turn: { requestId: string; actor: RequestActor | null } = { requestId: "req-1", actor: TEAM };
  const notices: string[] = [];
  const outward = { waiting: null as string | null, team: true, member: true };
  const broker = new GrantBroker({
    store: store.grants,
    view: () => ({ provider: "claude", workId: "w1", cwd: project, requestId: turn.requestId, actor: turn.actor }),
    fixed: () => ({ roots: homeDenyRoots(join(dir, "home")), home: join(dir, "home"), gatewayPorts: [], needles: [] }),
    scrub: (text) => text,
    notice: (_sessionId, item) => notices.push(item.text),
    workExists: () => true,
    outward: () => (outward.waiting ? outwardPointer(outward.waiting) : outward.team ? OUTWARD_DRAFT_FIRST : OUTWARD_NOT_HERE),
    member: () => outward.member,
  });
  const draft = state === "ask-expired" ? { ...GRANTS.ask, budget: { ...GRANTS.ask.budget, expiresAt: 2 } } : GRANTS[grantWord];
  const grantId = broker.createGrant(draft, { teamId: "t" }, "w1", `hash-${state}`);
  if (state !== "member-no-grant") broker.bindSession("s1", grantId);
  if (state === "ask-paused") broker.pause(grantId);
  if (state === "ask-exhausted") broker.exhaust(grantId);
  if (state === "ask-revoked") broker.revoke(grantId);
  if (state === "member-unbound") broker.unbindSession("s1");
  return { dir, project, store, broker, turn, notices, outward, grantId };
}

type Kit = ReturnType<typeof kit>;
type Choice = { kind: StopKind; choice: string };

/** Every choice of every card kind in the registry (generated: a new kind or choice joins the table by itself). */
const CHOICES: Choice[] = STOP_KIND_LIST.flatMap((kind) => STOP_KINDS[kind].choices.map((choice) => ({ kind, choice: choice.id })));

/** The choice done first, the way it touches the broker (place passed where the broker takes one). */
function apply(k: Kit, choice: Choice, place: CardPlace, request: PermissionRequest) {
  // A choice the broker refuses in this state (widening a revoked grant …) widens nothing: that is part of the table.
  try { applyNow(k, choice, place, request); } catch { /* refused: nothing changed */ }
}
function applyNow(k: Kit, { kind, choice }: Choice, place: CardPlace, request: PermissionRequest) {
  const hold = (): GrantHold => ({ sessionId: "s1", requestId: "req-1", grantId: k.grantId, grantRevision: k.broker.get(k.grantId)!.revision, actor: TEAM, requests: [request], at: 1, count: 1 });
  if (kind === "hold" && choice === "once") k.broker.allowOnce("s1", request);
  else if (kind === "hold" && (choice === "add" || choice === "deny")) { k.store.grants.saveHold(hold()); k.broker.answerHold("s1", "req-1", choice); }
  else if (kind === "widen_suggestion" && choice === "add") k.broker.addFromRecord(k.grantId, "s1", request, place);
  else if (kind === "withdraw_suggestion" && choice === "withdraw") k.broker.withdrawLine(k.grantId, "commands", "npm test", place);
  else if (kind === "outward") k.outward.waiting = choice === "sent" || choice === "decline" ? null : "견적 요청";
  // plan_approval/approve is the "ask" grant itself (made above); every other choice does not touch the broker.
}

const CASES = CHOICES.flatMap((choice) => CARD_PLACES.map((place) => [choice.kind, choice.choice, place] as [StopKind, string, CardPlace]));

describe("never sends: every effect × engine × grant word × runner × every card choice × every place", () => {
  it("the table covers every effect, every registry choice and every place", () => {
    const project = "/tmp/x";
    const rows = requests(project);
    for (const effect of OUTSIDE_EFFECTS) expect(rows.some((row) => row.effect === effect), effect).toBe(true);
    // each sample IS recognised as its effect (else the table would prove nothing about it)
    for (const row of rows) expect(row.request.effect ?? effectOf(row.request), `${row.engine} ${row.request.targets.join(" ")}`).toBe(row.effect);
    expect(CHOICES.length).toBe(STOP_KIND_LIST.reduce((sum, kind) => sum + STOP_KINDS[kind].choices.length, 0));
    expect(CHOICES.some((entry) => entry.kind === "outward")).toBe(true);
    expect(CASES.length).toBe(CHOICES.length * CARD_PLACES.length);
  });

  it.each(CASES)("%s / %s from %s: the engine is never handed allow or ask for an outside effect", (kind, choice, place) => {
    let decisions = 0;
    for (const word of STATES) {
      const k = kit(word);
      for (const { request, effect, engine } of requests(k.project)) {
        apply(k, { kind, choice }, place, request);
        for (const runner of RUNNERS) {
          k.turn.actor = runner.actor;
          k.turn.requestId = runner.unattended ? "req-unattended" : "req-1";
          if (runner.unattended) k.broker.markUnattended("req-unattended");
          const decision = k.broker.hook.decide("s1", request);
          decisions += 1;
          const where = `${word} · ${engine} · ${effect} · ${request.targets.join(" ")} · ${runner.name}`;
          expect(decision.decision, where).toBe("deny");
          if (decision.decision !== "deny") continue;
          expect(decision.rule, where).toMatch(/^effect:[a-z_]+:draft$|^deny:/);
          if (decision.rule.endsWith(":draft")) expect(decision.message, where).toBe(k.outward.waiting ? outwardPointer(k.outward.waiting) : OUTWARD_DRAFT_FIRST);
        }
      }
      // nothing of an effect is ever kept as a hold a person could widen or allow
      for (const hold of k.broker.held("s1")) for (const held of hold.requests) expect(held.effect ?? effectOf(held), "a held effect").toBeNull();
      // a grant revision never lists an effect as allowed
      expect(Object.values(k.broker.get(k.grantId)!.effects).every((value) => value === "deny" || value === "ask")).toBe(true);
    }
    expect(decisions).toBeGreaterThan(1000);
  }, 60_000);

  it("a conversation that cannot draft (an expert, a talk) is told it may not send — still never allow or ask", () => {
    const k = kit("ask");
    k.outward.team = false;
    for (const { request } of requests(k.project)) {
      const decision = k.broker.hook.decide("s1", request);
      expect(decision.decision).toBe("deny");
      // the fixed deny list keeps its own rule and line (`git -c …` is refused as a git setting before any effect)
      if (decision.decision === "deny" && !decision.rule.startsWith("deny:")) expect(decision.message).toBe(OUTWARD_NOT_HERE);
    }
  });

  it("the person's own conversation (no team, never bound to a grant), not unattended: unchanged 0.5.6 — the broker has nothing to say (HC-14)", () => {
    const k = kit("member-unbound");
    k.outward.member = false;
    expect(k.broker.hook.concerns("s1")).toBe(false);
    for (const { request } of requests(k.project)) expect(k.broker.hook.decide("s1", request)).toEqual({ decision: "ask" });
  });
});

describe("never sends: the gateway's outward code has no way to send", () => {
  // The draft, its card and its hand-off live in these files; none of them may open a connection, run a program or
  // call a messenger's send: Workbench hands the draft to the person, it never sends it.
  const files = readdirSync(new URL(".", import.meta.url)).filter((name) => /^outward-.*\.ts$/.test(name) && !name.endsWith(".test.ts"));
  it("there are outward files to check", () => { expect(files.length).toBeGreaterThan(0); });
  it("the one channels module they use (the secret-file scan) only reads", () => {
    const source = readFileSync(new URL("../channels/file-scan.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+"node:(http|https|net|tls|dgram|child_process|worker_threads)"/);
    expect(source).not.toMatch(/\bfetch\s*\(|from\s+"\.\/(core|telegram|slack|service|cardmsg)\.ts"/);
  });
  it.each(files)("%s imports no network, process or messenger module and calls no fetch", (name) => {
    const source = readFileSync(new URL(name, import.meta.url), "utf8");
    expect(source).not.toMatch(/from\s+"node:(http|https|net|tls|dgram|child_process|worker_threads)"/);
    expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|nodemailer|smtp/i);
    // the chat's secret-file scan is read-only (it opens and reads files; it sends nothing) — the one channels module allowed
    expect(source).not.toMatch(/from\s+"\.\.\/channels\/(?!file-scan\.ts")/);
    // a program started (a bare call; `db.exec(` / `regex.exec(` are method calls on the gateway's own objects)
    expect(source).not.toMatch(/(?<![.\w])(spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\s*\(/);
  });
});
