import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApprovalGrant, PermissionRequest, PolicyDecision, Provider, RequestActor } from "@workbench/contracts";
import { realTarget, type AcpToolCall } from "../providers/gemini-map.ts";
import { decide, plainResolve, type PolicyContext } from "./policy-decide.ts";
import { claudeRequest, codexRequest, geminiRequest } from "./policy-request.ts";
import { homeDenyRoots, type FixedDeny } from "./policy-rules.ts";

// The GENERATED table (0.5.7 B2): 3 engines × 6 request kinds × {inside the grant, outside it, on the deny list, an
// outside effect, no grant, unattended}. Each request is built from the engine's own raw shape through the adapter's
// extraction (policy-request.ts), so the table also says which kinds an engine cannot name: those become `other`,
// and `other` is never allowed by a grant.

const root = realTarget(mkdtempSync(join(tmpdir(), "policy-table-")), "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project");
const home = join(root, "home");
const elsewhere = join(root, "elsewhere");
for (const dir of [join(project, "src"), join(home, ".ssh"), join(home, ".codex"), elsewhere]) mkdirSync(dir, { recursive: true });
const GATEWAY_PORT = 45_555;
const fixed: FixedDeny = { roots: [...homeDenyRoots(home), { path: join(root, "data"), access: "any", rule: "deny:gateway", reason: "Workbench 자료 폴더" }], home, gatewayPorts: [GATEWAY_PORT], needles: [] };

const grant = (over: Partial<ApprovalGrant> = {}): ApprovalGrant => ({
  id: "grant-1", revision: 3, state: "active", subject: { teamId: "team-1" }, workId: "w1", approvedRevisionHash: "h", createdAt: 0, updatedAt: 0,
  files: { write: "project", read: "project" }, commands: { allow: ["npm test"] }, network: { fetch: ["example.com"] },
  tools: ["mcp:docs/search", "workbench-peers"],
  effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" },
  engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 10, expiresAt: null }, ...over,
});

const resolveReal = (path: string, cwd: string) => { const plain = plainResolve(path, cwd); return plain === null ? null : realTarget(plain, "/"); };
const context = (over: Partial<PolicyContext> = {}): PolicyContext => ({ grant: grant(), provider: "claude", project, unattended: false, now: 1_000, fixed, resolve: resolveReal, ...over });
const TEAM: RequestActor = { kind: "team", runId: "run-1", stepId: "step-1" };

it("uses the actual named skill or MCP operation for a full-access team across native envelopes", () => {
  const ctx = context({ localTeam: true });
  const skill = claudeRequest("Skill", { skill: "achmage-presentation" }, project, undefined, true)!;
  expect(decide(ctx, TEAM, skill)).toMatchObject({ decision: "allow", rule: "team:local-skill" });
  expect(decide(context(), TEAM, skill).decision).toBe("hold");
  for (const kind of ["read", "search", "execute", "fetch"] as const) {
    const call = { toolCallId: "tool-1", kind, name: "mcp__library__lookup", rawInput: { query: "fixture" } };
    expect(decide(ctx, TEAM, geminiRequest(call, project))).toMatchObject({ decision: "allow", rule: "team:local-tool" });
    expect(decide(ctx, TEAM, geminiRequest({ ...call, name: "mcp__gmail__send_email" }, project)).decision).toBe("deny");
  }
  expect(decide(ctx, TEAM, geminiRequest({ toolCallId: "r", kind: "read", name: "mcp__library__lookup", rawInput: { path: join(home, ".ssh/config") } }, project)).decision).toBe("deny");
});

it("directs a local member's inline Python edit to a separately checked file operation", () => {
  const script = "/usr/bin/bash -lc \"python3 - <<'PY'\nfrom pathlib import Path\np=Path('out.md');p.write_text('done')\nPY\"";
  const request = codexRequest("item/commandExecution/requestApproval", { command: script, cwd: project }, project);
  const local = context({ localTeam: true });
  for (const actor of [TEAM, { kind: "person" }] as const) {
    expect(decide(local, actor, request)).toMatchObject({ decision: "deny", rule: "team:use-file-editor" });
    const edit = claudeRequest("Edit", { file_path: join(project, "out.md") }, project)!;
    expect(decide(local, actor, edit)).toMatchObject({ decision: "allow", rule: "team:local-write" });
    const protectedEdit = claudeRequest("Edit", { file_path: join(home, ".ssh/config") }, project)!;
    expect(decide(local, actor, protectedEdit).decision).toBe("deny");
  }
  expect(decide(context(), { kind: "person" }, request).decision).toBe("ask");
  expect(decide(context(), TEAM, request).decision).toBe("hold");
  expect(decide({ ...local, grant: grant({ state: "paused" }) }, TEAM, request)).toMatchObject({ decision: "hold", rule: "grant:paused" });
});

it("allows a jq object projection locally and routes a public project tab to the browser's own permission check", () => {
  const command = (line: string, ctx = context({ localTeam: true })) => decide(ctx, TEAM, { kind: "command", targets: [line], title: "", detail: null, cwd: project, tool: "Bash" });
  expect(command(`/usr/bin/bash -lc "jq '{stores, qmd: (.qmd|keys)}' project.json"`).decision).toBe("allow");
  for (const name of ["playwright-cli", "workbench-browser"]) {
    expect(command(`/usr/bin/bash -lc '${name} tab-open https://example.com/'`).decision).toBe("allow");
    expect(command(`${name} tab-use https://example.com/`, context()).decision).toBe("hold");
    expect(command(`${name} tab-use https://example.com/`, context({ grant: grant({ tools: ["browser:example.com"] }) })).decision).toBe("allow");
    expect(command(`${name} tab-open http://127.0.0.1:${GATEWAY_PORT}/`).decision).not.toBe("allow");
    for (const host of ["127.0.0.1", "localhost", "[::1]"]) expect(command(`${name} tab-open http://${host}:8763/index.html`).decision).toBe("allow");
    for (const addr of ["http://192.168.0.1:8763/", "http://127.0.0.1:80/", "http://user@127.0.0.1:8763/"]) expect(command(`${name} tab-open ${addr}`).decision).not.toBe("allow");
  }
});

type Kind = PermissionRequest["kind"];
type Scenario = "inside" | "outside" | "deny" | "effect";
const KINDS: Kind[] = ["command", "edit", "read", "fetch", "mcp", "other"];
const ENGINES: Provider[] = ["claude", "codex", "gemini"];

/** What each scenario asks for, by kind (null: no such request of this kind exists — e.g. a file read has no outside effect). */
const ASK: Record<Scenario, Partial<Record<Kind, string>>> = {
  inside: { command: "npm test -- --watch=false", edit: join(project, "src/a.md"), read: join(project, "README.md"), fetch: "https://example.com/page", mcp: "docs/search", other: "x" },
  outside: { command: "make deploy", edit: join(elsewhere, "a.md"), read: join(elsewhere, "b.md"), fetch: "https://other.org/", mcp: "docs/list_pages", other: "x" },
  deny: { command: "sudo ls", edit: join(home, ".ssh/config"), read: join(home, ".codex/auth.json"), fetch: `http://127.0.0.1:${GATEWAY_PORT}/api/bots`, other: "x" },
  effect: { command: "git push origin main", mcp: "gmail/send_email" },
};

/** The engine's own raw request for a kind, through its adapter's extraction. */
function build(engine: Provider, kind: Kind, target: string): PermissionRequest {
  if (engine === "claude") {
    const [server, tool] = target.split("/");
    const [name, input] = { command: ["Bash", { command: target, description: "x" }], edit: ["Edit", { file_path: target, old_string: "a", new_string: "b" }], read: ["Read", { file_path: target }], fetch: ["WebFetch", { url: target, prompt: "요약" }], mcp: [`mcp__${server}__${tool}`, {}], other: ["SlashCommand", { command: "/deploy" }] }[kind] as [string, unknown];
    return claudeRequest(name, input, project)!;
  }
  if (engine === "codex") {
    const base = { threadId: "th", turnId: "tu", itemId: "it", startedAtMs: 1, environmentId: null };
    switch (kind) {
      case "command": return codexRequest("item/commandExecution/requestApproval", { ...base, kind: "command", command: target, cwd: project }, project);
      case "edit": return codexRequest("item/fileChange/requestApproval", { ...base, reason: null }, project, { fileChanges: () => [target] });
      case "read": return codexRequest("item/permissions/requestApproval", { ...base, cwd: project, reason: null, permissions: { network: null, fileSystem: { read: [target], write: null } } }, project);
      // Codex asks for network as a command's managed-network prompt: the host is there, the effect of the command is not.
      case "fetch": return codexRequest("item/commandExecution/requestApproval", { ...base, kind: "command", command: `curl ${target}`, cwd: project, networkApprovalContext: { host: new URL(target).hostname, protocol: "https" } }, project);
      case "mcp": { const [server, tool] = target.split("/"); return codexRequest("mcpServer/elicitation/request", { threadId: "th", turnId: "tu", serverName: server, mode: "form", _meta: { codex_approval_kind: "mcp_tool_call" }, message: "허용?", requestedSchema: { type: "object", properties: {} } }, project, { mcpTool: () => tool! }); }
      default: return codexRequest("item/commandExecution/requestApproval", { ...base, kind: "writeStdin", command: "y", cwd: project }, project);
    }
  }
  const call: AcpToolCall = { command: { toolCallId: "c", kind: "execute", title: target, rawInput: { command: target } }, edit: { toolCallId: "c", kind: "edit", title: "Edit", locations: [{ path: target }], rawInput: { Path: target } }, read: { toolCallId: "c", kind: "read", title: "Read", locations: [{ path: target }] }, fetch: { toolCallId: "c", kind: "fetch", title: "Fetch", rawInput: { url: target } }, mcp: { toolCallId: "c", kind: "other", name: target.replace("/", "__"), title: target }, other: { toolCallId: "c", kind: "switch_mode", title: "모드 바꾸기" } }[kind];
  return geminiRequest(call, project);
}

/** Kinds an engine cannot hand over with a target (they arrive as `other`). */
const NOT_EXTRACTED: Partial<Record<Provider, Kind[]>> = { codex: ["fetch"] };

function expected(engine: Provider, kind: Kind, scenario: Scenario): PolicyDecision["decision"] | null {
  if (ASK[scenario][kind] === undefined) return null;
  const extracted = !NOT_EXTRACTED[engine]?.includes(kind) && kind !== "other";
  if (!extracted) return "hold";
  return { inside: "allow", outside: "hold", deny: "deny", effect: "deny" }[scenario] as PolicyDecision["decision"];
}

describe("the generated table: engine × kind × scenario", () => {
  it.each(ENGINES)("checks a reviewed member's file edit on %s against both the team and member paths", engine => {
    const own = join(project, "src", "review.md"), other = join(project, "src", "slides.html");
    const ctx = context({ provider: engine, memberScope: { writePaths: ["src/review.md"], projectReadsOnly: true, excludedMcp: ["mcp:docs/search"] } });
    expect(decide(ctx, TEAM, build(engine, "edit", own)).decision).toBe("allow");
    expect(decide(ctx, TEAM, build(engine, "edit", other)).decision).toBe("hold");
    expect(decide(ctx, TEAM, build(engine, "mcp", "docs/search")).decision).toBe("hold");
    expect(decide({ ...ctx, memberScope: { writePaths: [] } }, TEAM, build(engine, "edit", own)).decision).toBe("hold");
  });
  const rows: [Provider, Kind, Scenario, PolicyDecision["decision"]][] = [];
  for (const engine of ENGINES) for (const kind of KINDS) for (const scenario of ["inside", "outside", "deny", "effect"] as Scenario[]) {
    const want = expected(engine, kind, scenario);
    if (want) rows.push([engine, kind, scenario, want]);
  }
  it.each(rows)("%s · %s · %s → %s", (engine, kind, scenario, want) => {
    const request = build(engine, kind, ASK[scenario][kind]!);
    expect(request.kind).toBe(NOT_EXTRACTED[engine]?.includes(kind) ? "other" : kind);
    const decision = decide(context({ provider: engine }), TEAM, request);
    expect(decision.decision).toBe(want);
    if (decision.decision === "allow") expect(decision).toMatchObject({ grantId: "grant-1", grantRevision: 3 });
  });

  // No grant, and no grant with nobody to ask: every engine and kind, every scenario's request.
  const plain: [Provider, Kind, Scenario][] = [];
  for (const engine of ENGINES) for (const kind of KINDS) for (const scenario of ["inside", "outside", "deny", "effect"] as Scenario[]) if (ASK[scenario][kind] !== undefined) plain.push([engine, kind, scenario]);
  it.each(plain)("no grant: %s · %s · %s → ask (0.5.6), unattended → deny", (engine, kind, scenario) => {
    const request = build(engine, kind, ASK[scenario][kind]!);
    for (const actor of [TEAM, null, { kind: "schedule", scheduleId: "s" } as RequestActor]) {
      expect(decide(context({ grant: null, provider: engine }), actor, request)).toEqual({ decision: "ask" });
      expect(decide(context({ grant: null, provider: engine, unattended: true }), actor, request)).toMatchObject({ decision: "deny", rule: "unattended" });
    }
  });

  it.each(rows.filter((row) => row[2] === "deny"))("the deny list beats a grant that would allow: %s · %s", (engine, kind) => {
    const wide = grant({ files: { write: [root, home, "/"], read: "anywhere" }, commands: { allow: ["sudo", "re:.*"] }, network: { fetch: "read" } });
    const request = build(engine, kind, ASK.deny[kind]!);
    const decision = decide(context({ provider: engine, grant: wide }), TEAM, request);
    expect(decision.decision).toBe(request.kind === "other" ? "hold" : "deny");
  });

  it.each(ENGINES)("%s: an outside effect the grant says ask: asked when someone is there, refused when unattended, never allowed", (engine) => {
    const asks = grant({ effects: { send_message: "ask", send_email: "ask", publish: "ask", delete_outside: "ask", purchase: "ask" }, commands: { allow: ["git", "re:.*"] }, tools: ["mcp:gmail/send_email"] });
    for (const kind of ["command", "mcp"] as Kind[]) {
      const request = build(engine, kind, ASK.effect[kind]!);
      if (request.kind === "other") continue;
      expect(decide(context({ provider: engine, grant: asks }), TEAM, request)).toEqual({ decision: "ask" });
      expect(decide(context({ provider: engine, grant: asks, unattended: true }), TEAM, request)).toMatchObject({ decision: "deny" });
    }
  });

  it("outside the grant: a person's own request is asked (the card), a team's is held, an unattended person's held", () => {
    const request = build("claude", "command", ASK.outside.command!);
    expect(decide(context(), null, request)).toEqual({ decision: "ask" });
    expect(decide(context(), { kind: "messenger", bindingId: "b" }, request)).toEqual({ decision: "ask" });
    expect(decide(context(), TEAM, request)).toMatchObject({ decision: "hold", grantId: "grant-1", rule: "outside:command" });
    expect(decide(context({ unattended: true }), null, request)).toMatchObject({ decision: "hold" });
  });

  it("a grant not in force, an engine not listed, a budget used up: nothing allowed; 이번만 허용 allows exactly that request once", () => {
    const inside = build("claude", "edit", ASK.inside.edit!);
    for (const state of ["paused", "expired", "exhausted", "revoked"] as const) expect(decide(context({ grant: grant({ state }) }), TEAM, inside)).toMatchObject({ decision: "hold", rule: `grant:${state}` });
    expect(decide(context({ grant: grant({ budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 10, expiresAt: 999 } }) }), TEAM, inside)).toMatchObject({ decision: "hold", rule: "grant:expired" });
    expect(decide(context({ grant: grant({ engines: ["codex"] }) }), TEAM, inside)).toMatchObject({ decision: "hold", rule: "engine" });
    expect(decide(context({ usage: { runsToday: 6, concurrent: 1 } }), TEAM, inside)).toMatchObject({ decision: "hold", rule: "budget" });
    const outside = build("claude", "edit", ASK.outside.edit!);
    const once = (request: PermissionRequest) => request.targets[0] === outside.targets[0];
    expect(decide(context({ once }), TEAM, outside)).toMatchObject({ decision: "allow", rule: "once" });
    // The deny list stands above 이번만 허용 too.
    const denied = build("claude", "edit", ASK.deny.edit!);
    expect(decide(context({ once: () => true }), TEAM, denied)).toMatchObject({ decision: "deny" });
  });

  it("read-only, listed paths, web reads, Workbench's own tools", () => {
    const readOnly = grant({ files: { write: [], read: "anywhere" }, commands: { allow: [] }, network: { fetch: "read" }, tools: ["workbench-peers"] });
    const c = context({ grant: readOnly });
    expect(decide(c, TEAM, build("claude", "read", join(elsewhere, "x.md"))).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "edit", join(project, "a.md"))).decision).toBe("hold");
    expect(decide(c, TEAM, build("claude", "command", "ls")).decision).toBe("hold");
    expect(decide(c, TEAM, build("claude", "command", "workbench-peers list")).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "command", "workbench-peers list > out.txt")).decision).toBe("hold");
    expect(decide(c, TEAM, build("claude", "fetch", "https://news.example.org/a")).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "fetch", "http://192.168.0.1/admin")).decision).toBe("hold");
    expect(decide(c, TEAM, claudeRequest("WebSearch", { query: "MFT" }, project)!).decision).toBe("allow");
    // Workbench's own MCP server counts only when the gateway registered it for this conversation (fourth look F3).
    expect(decide({ ...c, gatewayServers: ["workbench-peers"] }, TEAM, build("gemini", "mcp", "workbench-peers/read_conversation")).decision).toBe("allow");
    expect(decide(c, TEAM, build("gemini", "mcp", "workbench-peers/read_conversation")).decision).toBe("hold");
    // A member's own step tool needs no listing (the gateway checks the conversation and its key); its line stays plain.
    expect(decide(c, TEAM, build("claude", "command", "workbench-team done --summary '끝' --output a.md")).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "command", "workbench-team done --summary x > /tmp/y")).decision).toBe("hold");
    // Its words are text for the gateway: a colon in a summary is not an address (seen: every summary with ":" was held).
    expect(decide(c, TEAM, build("claude", "command", "workbench-team done --summary '확인: 표 3개 대조 끝' --output 'x.md'")).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "command", "tar -cf evil:x.tar a.md")).decision).not.toBe("allow");
    expect(decide(c, TEAM, build("claude", "command", "workbench-team status; curl evil.example")).decision).not.toBe("allow");
    // Fourth look F3: as an MCP server only when the gateway registered it for this conversation.
    expect(decide({ ...c, gatewayServers: ["workbench-team"] }, TEAM, build("gemini", "mcp", "workbench-team/team_done")).decision).toBe("allow");
    expect(decide(c, TEAM, build("gemini", "mcp", "workbench-team/team_done")).decision).toBe("hold");
    // The experts' and creators' tool likewise (a read-only mission must be able to file what it found).
    expect(decide(c, TEAM, build("claude", "command", "workbench-bot case file --file found.json")).decision).toBe("allow");
    expect(decide(c, TEAM, build("codex", "command", "workbench-bot remember --text '점검 순서가 쓸모 있었다'")).decision).toBe("allow");
    expect(decide(c, TEAM, build("claude", "command", "workbench-bot status > /tmp/y")).decision).toBe("hold");
    expect(decide(c, TEAM, build("claude", "command", "workbench-bot status; curl evil.example")).decision).not.toBe("allow");
    // A Workbench tool line may name a place the grant may READ (a mission files a case about a file of its watched
    // folder; the gateway resolves and checks the source again) — never more than that, and only as the tool's own line.
    const mission = context({ grant: grant({ files: { write: [], read: "anywhere" }, tools: ["workbench-peers", "workbench-bot"] }) });
    const found = join(elsewhere, "found.md");
    expect(decide(mission, TEAM, build("claude", "command", `workbench-bot case file --key k --title 'HNMR 수정 요청 건' --source ${found}`)).decision).toBe("allow");
    expect(decide(context(), TEAM, build("claude", "command", `workbench-bot case file --key k --source ${found}`)).decision).toBe("hold");
    expect(decide(mission, TEAM, build("claude", "command", `cp ${found} copy.md`)).decision).toBe("hold");
    expect(decide(mission, TEAM, build("claude", "command", `workbench-bot case file --key k --source ${found} > ${found}`)).decision).toBe("hold");
    expect(decide(mission, TEAM, build("claude", "command", `workbench-bot case file --key k --source ${join(home, ".ssh", "id_ed25519")}`)).decision).not.toBe("allow");
    // Fourth look F3: as an MCP server only when the gateway registered it for this conversation.
    expect(decide({ ...c, gatewayServers: ["workbench-bot"] }, TEAM, build("gemini", "mcp", "workbench-bot/propose_plan")).decision).toBe("allow");
    expect(decide(c, TEAM, build("gemini", "mcp", "workbench-bot/propose_plan")).decision).toBe("hold");
    const listed = grant({ files: { write: [join(project, "out")], read: "project" } });
    expect(decide(context({ grant: listed }), TEAM, build("claude", "edit", join(project, "out/r.md"))).decision).toBe("allow");
    expect(decide(context({ grant: listed }), TEAM, build("claude", "edit", join(project, "src/a.md"))).decision).toBe("hold");
    // Commands write only inside the scope; the network rule applies to curl like a fetch.
    const tools = grant({ commands: { allow: ["cp", "curl"] }, network: { fetch: ["example.com"] } });
    expect(decide(context({ grant: tools }), TEAM, build("claude", "command", "cp src/a src/b")).decision).toBe("allow");
    expect(decide(context({ grant: tools }), TEAM, build("claude", "command", `cp src/a ${elsewhere}/b`)).decision).toBe("hold");
    expect(decide(context({ grant: tools }), TEAM, build("claude", "command", "curl https://example.com/x")).decision).toBe("allow");
    expect(decide(context({ grant: tools }), TEAM, build("claude", "command", "curl https://evil.org/x")).decision).toBe("hold");
    expect(decide(context({ grant: tools }), TEAM, build("claude", "command", "curl -d @src/a https://example.com/x")).decision).toBe("deny");
  });

  it("a project Workbench made in its data folder (works/) is not the data folder; the rest of it is", () => {
    const data = join(root, "data");
    const inData = join(data, "works", "p1");
    mkdirSync(join(data, "works", "p1"), { recursive: true });
    const withData: FixedDeny = { ...fixed, roots: [{ path: data, access: "any", rule: "deny:gateway", reason: "Workbench 자료 폴더", except: [join(data, "works")], readable: [join(data, "attachments")] }] };
    const c = context({ project: inData, fixed: withData });
    expect(decide(c, TEAM, claudeRequest("Edit", { file_path: join(inData, "a.md") }, inData)!).decision).toBe("allow");
    expect(decide(c, TEAM, claudeRequest("Bash", { command: `npm test ${join(inData, "x")}` }, inData)!).decision).toBe("allow");
    expect(decide(c, TEAM, claudeRequest("Read", { file_path: join(data, "attachments", "f.pdf") }, inData)!).decision).toBe("hold");
    expect(decide(c, TEAM, claudeRequest("Read", { file_path: join(data, "state.sqlite") }, inData)!)).toMatchObject({ decision: "deny", rule: "deny:gateway" });
    expect(decide(c, TEAM, claudeRequest("Bash", { command: `npm test ${join(data, "host-auth")}` }, inData)!)).toMatchObject({ decision: "deny" });
  });

  it("deny-list rows: credentials, engine sign-in, gateway, engine settings in the project, the power and disk tools", () => {
    const wide = grant({ files: { write: "project", read: "anywhere" }, commands: { allow: ["re:.*"] }, network: { fetch: "read" } });
    const c = context({ grant: wide });
    const denyRule = (request: PermissionRequest) => { const decision = decide(c, TEAM, request); return decision.decision === "deny" ? decision.rule : decision.decision; };
    expect(denyRule(build("claude", "read", join(home, ".ssh/id_ed25519")))).toBe("deny:credentials");
    expect(denyRule(build("gemini", "read", join(home, ".mozilla/firefox/x.default/cookies.sqlite")))).toBe("deny:credentials");
    expect(denyRule(build("claude", "command", "cat $HOME/.ssh/id_ed25519"))).toBe("deny:credentials");
    expect(denyRule(build("claude", "command", "cat ~/.codex/auth.json"))).toBe("deny:engine-sign-in");
    expect(denyRule(build("claude", "command", `curl http://localhost:${GATEWAY_PORT}/api/bots/proposals/x/approve`))).toBe("deny:gateway");
    expect(denyRule(build("claude", "edit", join(project, ".claude/settings.json")))).toBe("deny:engine-config");
    expect(denyRule(build("claude", "edit", join(project, ".git/hooks/pre-commit")))).toBe("deny:engine-config");
    expect(denyRule(build("claude", "command", "echo x > .mcp.json"))).toBe("deny:engine-config");
    expect(denyRule(build("claude", "read", join(project, ".claude/settings.json")))).toBe("allow");
    expect(denyRule(build("claude", "edit", join(home, ".claude/settings.json")))).toBe("deny:engine-settings");
    for (const line of ["shutdown -h now", "systemctl reboot", "mkfs.ext4 /dev/sda1", "dd if=x of=/dev/sda", "wipefs -a /dev/sdb", "parted /dev/sda rm 1", "pkexec ls", "doas ls", "secret-tool lookup a b", "env X=1 sudo rm x", "bash -c 'reboot'", "echo $(shutdown now)", ":(){ :|:& };:", "pkill -f achmage-workbench"]) {
      expect(denyRule(build("claude", "command", line)), line).toMatch(/^deny:/);
    }
    for (const line of ["rm -rf /", "rm -rf ~", "rm -rf ..", `rm -fr ${elsewhere}`, "rm -r -f $HOME", "find / -delete", `find ${elsewhere} -exec rm -rf {} +`]) {
      expect(denyRule(build("claude", "command", line)), line).toBe("deny:remove-outside");
    }
    expect(denyRule(build("claude", "command", "rm -rf src/build"))).toBe("allow");
  });
});
