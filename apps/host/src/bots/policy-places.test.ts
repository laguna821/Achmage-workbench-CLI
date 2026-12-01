import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApprovalGrant, PermissionRequest, RequestActor } from "@workbench/contracts";
import { realTarget } from "../providers/gemini-map.ts";
import { Store } from "../store.ts";
import { GrantBroker } from "./grant-broker.ts";
import { plainLine } from "./policy-command.ts";
import { decide, denyResolve, plainResolve, type PolicyContext } from "./policy-decide.ts";
import { claudeRequest } from "./policy-request.ts";
import { homeDenyRoots, type FixedDeny } from "./policy-rules.ts";

// Third look at the grants (ux/reviews/grants-057-security-review.md § "Third look at 956f455"), pinned:
// T1 a covered line names no place outside the write scope (generated: programs × option spellings × targets);
// T2 zsh `=word`; T3 / T4 "범위에 추가" adds exact entries; E quoted words may hold `( ) ? & #`.

const root = realTarget(mkdtempSync(join(tmpdir(), "policy-places-")), "/");
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, "project"), elsewhere = join(root, "elsewhere"), home = join(root, "home");
for (const dir of [join(project, "sub"), join(project, "out"), elsewhere, join(elsewhere, "docs"), join(home, ".config/autostart"), join(home, ".local/bin")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(project, "a.md"), "a");
writeFileSync(join(project, "a.tar"), "");
writeFileSync(join(elsewhere, "private.md"), "private");
writeFileSync(join(elsewhere, "docs/private.md"), "private");
symlinkSync(elsewhere, join(project, "outlink"));
const fixed: FixedDeny = { roots: homeDenyRoots(home), home, gatewayPorts: [45_555], needles: [] };
const PROGRAMS = ["cat", "cp", "sort", "pandoc", "tar", "make", "git log", "grep", "sed", "head", "wc", "python3", "node", "Rscript", "kordoc", "zip", "unzip", "mkdir", "touch", "curl"];
const grant = (over: Partial<ApprovalGrant> = {}): ApprovalGrant => ({
  id: "g1", revision: 1, state: "active", subject: { teamId: "t" }, workId: "w", approvedRevisionHash: "h", createdAt: 0, updatedAt: 0,
  files: { write: "project", read: "project" }, commands: { allow: [...PROGRAMS, "cd", "ls"] }, network: { fetch: "read" }, tools: [],
  effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" },
  engines: ["claude", "codex", "gemini"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 10, expiresAt: null }, ...over,
});
const context = (over: Partial<PolicyContext> = {}): PolicyContext => ({ grant: grant(), provider: "claude", project, unattended: true, now: 1, fixed, resolve: plainResolve, denyResolve, readable: [], ...over });
const TEAM: RequestActor = { kind: "team", runId: "r", stepId: "s" };
const bash = (command: string, cwd = project) => claudeRequest("Bash", { command }, cwd)!;
const verdict = (request: PermissionRequest, over: Partial<PolicyContext> = {}) => decide(context(over), TEAM, request).decision;
const refused = (decision: string) => decision === "deny" || decision === "hold";

describe("T1: a covered line names no place outside the write scope", () => {
  // The reviewer's lines, verbatim (with this test's folders).
  it.each([
    "sort -o ~/.bashrc a.md", "cp -t ~/.config/autostart a.md", "cd ~ ; cp a.md .bashrc", "pandoc a.md -o ~/.local/bin/ls",
    `cat ${elsewhere}/private.md`, "cat ../elsewhere/private.md", `cd ${elsewhere} ; curl -o private.md https://example.com/x`, "cd .. ; cp project/a.md elsewhere/private.md",
    `cd ${elsewhere} ; ls`, `pandoc a.md -o ${elsewhere}/x.docx`, `sort -o ${elsewhere}/private.md a.md`, `git log --output=${elsewhere}/private.md`,
    `git log -p --output ${elsewhere}/x`, `cp -t ${elsewhere} a.md`, `cp --target-directory=${elsewhere} a.md`, `tar -cf ${elsewhere}/x.tar a.md`,
    `tar --directory=${elsewhere} -xf a.tar`, `make -C ${elsewhere}`, `make -f ${elsewhere}/Makefile`, `npm test -- --prefix=${elsewhere}`,
    `python3 scripts/run.py ${elsewhere}/private.md`, "cd", "cd -", "pushd sub", "popd",
  ])("%s", (line) => {
    expect(refused(verdict(bash(line), { grant: grant({ commands: { allow: [...PROGRAMS, "cd", "ls", "npm test", "python3 scripts/run.py", "pushd", "popd"] } }) }))).toBe(true);
  });

  // Generated: each program × each option spelling × each target. Covered only for a target inside the project.
  const spellings: [string, (target: string) => string][] = [["separate", (target) => `-o ${target}`], ["=", (target) => `--output=${target}`], ["attached", (target) => `-o${target}`]];
  const targets: [string, string, string, boolean][] = [
    ["inside", "", "out/x.txt", true], ["outside (absolute)", "", `${elsewhere}/x.txt`, false], ["outside (~/)", "", "~/x.txt", false],
    ["outside (../)", "", "../elsewhere/x.txt", false], ["outside (a link)", "", "outlink/x.txt", false], ["outside (cd first)", `cd ${elsewhere} ; `, "x.txt", false],
    ["inside (cd first)", "cd sub ; ", "x.txt", true],
  ];
  const rows: [string, string, string, string, boolean][] = [];
  for (const program of PROGRAMS) for (const [spelling, spell] of spellings) for (const [where, before, target, inside] of targets) {
    rows.push([program, spelling, where, program === "curl" ? `${before}curl ${spell(target)} https://example.com/x` : `${before}${program} ${spell(target)} a.md`, inside]);
  }
  it.each(rows)("%s · %s · %s: %s → covered %s", (_program, _spelling, _where, line, covered) => {
    const decision = verdict(bash(line));
    if (covered) expect(decision).toBe("allow");
    else expect(refused(decision)).toBe(true);
  });

  it("a request's own folder must be inside the write scope", () => {
    expect(verdict(bash("cat a.md", elsewhere))).toBe("hold");
    expect(verdict(bash("cat a.md", join(project, "sub")))).toBe("allow");
  });

  it("read-only places of a grant do not make a command covered (a command can write what it names)", () => {
    const reads = grant({ files: { write: "project", read: "anywhere", readPaths: [elsewhere] } });
    expect(verdict(claudeRequest("Read", { file_path: join(elsewhere, "private.md") }, project)!, { grant: reads })).toBe("allow");
    expect(verdict(bash(`cat ${elsewhere}/private.md`), { grant: reads })).toBe("hold");
  });

  it("a URL-looking word is a place outside for any program but a covered fetch program", () => {
    expect(verdict(bash("pandoc https://example.com/a.md -o out/a.docx"))).toBe("hold");
    expect(verdict(bash("pandoc file:///etc/passwd -o out/a.docx"))).toBe("hold");
    expect(verdict(bash("curl -o out/a.html https://example.com/a"))).toBe("allow");
  });
});

describe("T2: zsh's =word, with the other tilde and expansion forms", () => {
  it.each<[string, boolean]>([
    ["cat =ls", false], ["curl -o =ls https://example.com/x", false], ["cp a.md =tool", false], ["cat ==ls", false],
    ["cat ~root/x", false], ["cat ~+/x", false], ["cat ~-/x", false], ["cat $HOME/x", false], ["cat {a,b}", false],
    ["cat a=b", true], ["git log --format=x", true], ["cat \"=ls\"", true], ["cat ~/x", true],
  ])("%s → plain %s", (line, plain) => {
    expect(plainLine(line)).toBe(plain);
  });
});

describe("E: quoted words may hold ( ) ? & #", () => {
  it.each<[string, string]>([
    [`unzip "자료(1).zip"`, "allow"], [`cat "보고서(최종).md"`, "allow"], [`curl -o out/r.html "https://example.com/search?q=1&lang=ko#top"`, "allow"],
    ["curl -o out/r.html https://example.com/search?q=1", "hold"], ["unzip 자료(1).zip", "hold"], [`cat "a$b"`, "hold"], [`cat "a!b"`, "hold"], ["cat \"a`b\"", "hold"],
  ])("%s → %s", (line, want) => {
    expect(verdict(bash(line))).toBe(want);
  });
});

describe("T3 / T4: 범위에 추가 adds exact entries", () => {
  function kit() {
    const store = new Store(join(mkdtempSync(join(root, "kit-")), "state.sqlite"));
    const turn = { requestId: "r1" };
    const broker = new GrantBroker({ store: store.grants, view: () => ({ provider: "claude", workId: "w", cwd: project, requestId: turn.requestId, actor: TEAM }), fixed: () => fixed, scrub: (text) => text, notice: () => undefined, home });
    const id = broker.createGrant({ files: { write: "project", read: "project" }, commands: { allow: [] }, network: { fetch: "read" }, tools: [], effects: { send_message: "deny", send_email: "deny", publish: "deny", delete_outside: "deny", purchase: "deny" }, engines: ["claude"], budget: { maxConcurrent: 1, maxRunsPerDay: 5, maxSteps: 5, expiresAt: null } }, { teamId: "t" }, "w", "h");
    broker.bindSession("s", id);
    const add = (request: PermissionRequest) => { turn.requestId = `r${Math.random()}`; expect(broker.decideFor("s", request).decision).toBe("hold"); return broker.answerHold("s", turn.requestId, "add"); };
    return { store, broker, id, add };
  }

  it.each<[string, string[], string[]]>([
    ["sort a.md", ["sort a.md"], ["sort a.md -o out/x", "sort a.md a.md", "sort"]],
    ["git log", ["git log"], ["git log --output=out/x", "git log -p"]],
    ["cat a.md", ["cat a.md"], ["cat a.md out/x", "cat a.mdx"]],
    ["curl https://example.com/x", ["curl https://example.com/x"], ["curl https://example.com/x https://example.com/y -o a.md", "curl https://example.com/x -o out/a"]],
  ])("added %s → allowed exactly %j, still held %j", (held, allowed, stillHeld) => {
    const { store, broker, id, add } = kit();
    expect(add(bash(held)).added).toHaveLength(1);
    expect(broker.get(id)!.commands.allow).toEqual([`exact:[.] ${held}`]);
    for (const line of allowed) expect(broker.decideFor("s", bash(line)).decision, line).toBe("allow");
    for (const line of stillHeld) expect(broker.decideFor("s", bash(line)).decision, line).toBe("hold");
    // The same line from another folder means something else: held.
    expect(broker.decideFor("s", bash(held, join(project, "sub"))).decision).toBe("hold");
    store.close();
  });

  it("a held file adds that file only; a held folder search adds the folder for reading, saying so", () => {
    const { store, broker, id, add } = kit();
    add(claudeRequest("Write", { file_path: join(elsewhere, "new"), content: "x" }, project)!);
    expect(broker.get(id)!.files.write).toEqual([".", `exact:${join(elsewhere, "new")}`]);
    expect(broker.decideFor("s", claudeRequest("Write", { file_path: join(elsewhere, "new"), content: "x" }, project)!).decision).toBe("allow");
    expect(broker.decideFor("s", claudeRequest("Write", { file_path: join(elsewhere, "new/deeper/x.sh"), content: "x" }, project)!).decision).toBe("hold");
    add(claudeRequest("Read", { file_path: join(elsewhere, "private.md") }, project)!);
    expect(broker.get(id)!.files.readPaths).toEqual([`exact:${join(elsewhere, "private.md")}`]);
    expect(broker.decideFor("s", claudeRequest("Read", { file_path: join(elsewhere, "docs/private.md") }, project)!).decision).toBe("hold");
    add(claudeRequest("Grep", { pattern: "x", path: join(elsewhere, "docs") }, project)!);
    expect(broker.get(id)!.files.readPaths).toContain(`tree:${join(elsewhere, "docs")}`);
    expect(broker.decideFor("s", claudeRequest("Read", { file_path: join(elsewhere, "docs/private.md") }, project)!).decision).toBe("allow");
    store.close();
  });
});
