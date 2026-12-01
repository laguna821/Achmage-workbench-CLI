import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApprovalGrant, PermissionRequest, RequestActor } from "@workbench/contracts";
import { realTarget } from "../providers/gemini-map.ts";
import { decide, denyResolve, plainResolve, type PolicyContext } from "./policy-decide.ts";
import { claudeRequest, geminiRequest } from "./policy-request.ts";
import { homeDenyRoots, type FixedDeny } from "./policy-rules.ts";

// Fourth look at the grants (ux/reviews/grants-057-security-review.md § "Fourth look at 539c4d4 + wiring"), pinned with
// generated tables: F1 addresses (`host:path`, `a:/x`, `@/x`, `a,/x`), F2 a line that leaves the shell elsewhere, F3
// Workbench's MCP servers by the gateway's registration, the archive opt-ins (`tar -P`, `unzip -:`), systemd units.

const root = realTarget(mkdtempSync(join(tmpdir(), "policy-fourth-")), "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project"), elsewhere = join(root, "elsewhere"), home = join(root, "home");
for (const dir of [join(project, "sub"), elsewhere]) mkdirSync(dir, { recursive: true });
for (const file of ["a.md", "b.md", "a.tar", "a.zip", "requirements.txt"]) writeFileSync(join(project, file), "");
symlinkSync(elsewhere, join(project, "sub", "lnk"));
const fixed: FixedDeny = { roots: homeDenyRoots(home), home, gatewayPorts: [45_555], needles: [] };
const PROGRAMS = ["tar -cf", "git clone", "git remote add o", "cp", "python3 scripts/run.py", "pandoc -o", "unzip -d", "sort -o", "zip -r", "make -f"];
const grant = (over: Partial<ApprovalGrant> = {}): ApprovalGrant => ({
  id: "g1", revision: 1, state: "active", subject: { teamId: "t" }, workId: "w", approvedRevisionHash: "h", createdAt: 0, updatedAt: 0,
  files: { write: "project", read: "project" }, commands: { allow: ["tar", "git", "cp", "python3", "pandoc", "unzip", "sort", "zip", "make", "cat", "ls", "cd", "pushd", "popd", "npm run", "curl", "systemctl", "loginctl", "pip install"] },
  network: { fetch: "read" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" },
  engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 10, expiresAt: null }, ...over,
});
const context = (over: Partial<PolicyContext> = {}): PolicyContext => ({ grant: grant(), provider: "claude", project, unattended: true, now: 1, fixed, resolve: plainResolve, denyResolve, readable: [], ...over });
const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };
const bash = (command: string, cwd = project) => claudeRequest("Bash", { command }, cwd)!;
const verdict = (request: PermissionRequest, over: Partial<PolicyContext> = {}) => decide(context(over), TEAM, request).decision;
const refused = (decision: string) => decision === "deny" || decision === "hold";

describe("F1: an address on the line is not a project path (generated)", () => {
  const ADDRESSES = ["evil:/tmp/x.tar", "evil:x.tar", "evil:repo", "user@evil:x", "a:/etc", "--path=a:/etc", "--path=evil:x", "@/etc/hosts", "a.md,/etc/hosts", "a.md:/etc/hosts", "-oevil:x", "ssh://evil/x", "file:///etc/passwd", "https://example.com/x"];
  const rows: [string, string][] = [];
  for (const program of PROGRAMS) for (const address of ADDRESSES) rows.push([program, `${program} ${address} a.md`]);
  it.each(rows)("%s: %s → not covered", (_program, line) => {
    expect(refused(verdict(bash(line)))).toBe(true);
  });
  it.each<[string, string]>([
    ["cp a.md,b.md out", "allow"], ["python3 scripts/run.py @a.md", "allow"], ["python3 scripts/run.py --files=a.md,b.md", "allow"], ["cp a.md b.md", "allow"],
    ["curl -o out.html https://example.com/x", "allow"], ["npm run test:unit", "hold"], ["npm run build", "allow"], ["pip install -r requirements.txt", "allow"],
  ])("%s → %s", (line, want) => {
    expect(verdict(bash(line))).toBe(want);
  });
});

describe("F2: a covered line may not leave the shell somewhere else", () => {
  it.each<[string, string]>([
    ["cd sub", "hold"], ["cd sub ; ls", "allow"], ["cd sub && ls", "allow"], ["ls && cd sub", "hold"], ["cd sub && ls && cd ..", "hold"],
    ["pushd sub", "hold"], ["popd", "hold"], ["cd", "hold"], ["cd -", "hold"], ["cd sub ; cat lnk", "hold"],
  ])("%s → %s", (line, want) => {
    expect(verdict(bash(line))).toBe(want);
  });
  it("the reviewer's pair: after a covered line, the next one is judged where the engine says it is", () => {
    expect(verdict(bash("cd sub"))).toBe("hold");
    expect(verdict(bash("cat lnk", join(project, "sub")))).toBe("hold");
  });
});

describe("archive opt-ins and systemd units", () => {
  it.each(["tar -P -xf a.tar", "tar -xPf a.tar", "tar xPf a.tar", "tar --absolute-names -xf a.tar", "tar --absolute-paths -xf a.tar", "unzip -: a.zip", "unzip -o: a.zip"])("%s → hold", (line) => {
    expect(verdict(bash(line))).toBe("hold");
  });
  it.each(["tar -xf a.tar", "tar -cf out.tar a.md", "unzip a.zip", "unzip -o a.zip"])("%s → allow", (line) => {
    expect(verdict(bash(line))).toBe("allow");
  });
  const units: string[] = [];
  for (const scope of ["", "--user "]) for (const verb of ["enable", "reenable", "link", "edit", "preset", "add-wants", "set-environment", "mask"]) units.push(`systemctl ${scope}${verb} x.service`);
  it.each([...units, "loginctl enable-linger", "crontab f"])("%s → deny", (line) => {
    expect(decide(context(), TEAM, bash(line))).toMatchObject({ decision: "deny", rule: "deny:start-place" });
  });
  it("pip install --user stays covered (it writes the program's own default places; stated in the report)", () => {
    expect(verdict(bash("pip install --user pandas"))).toBe("allow");
  });
});

describe("F3: Workbench's own MCP servers by the gateway's registration, not by name", () => {
  const call = (name: string) => geminiRequest({ toolCallId: "c", kind: "other", name, title: name }, project);
  it.each<[string, string[], string]>([
    ["workbench-team__report", [], "hold"], ["workbench-team__report", ["workbench-team"], "allow"], ["workbench-bot__propose", [], "hold"],
    ["workbench-bot__propose", ["workbench-bot"], "allow"], ["workbench-team__report", ["workbench-bot"], "hold"],
  ])("%s with the gateway's servers %j → %s", (name, servers, want) => {
    expect(verdict(call(name), { provider: "gemini", gatewayServers: servers })).toBe(want);
  });
  it("Claude's MCP form of a gateway tool is never Workbench's (the gateway hands Claude none)", () => {
    expect(verdict(claudeRequest("mcp__workbench-team__report", {}, project)!, { gatewayServers: [] })).toBe("hold");
  });
});
